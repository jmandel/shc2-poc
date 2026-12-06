/**
 * oncology-mcode model: Portable cancer treatment, molecular biomarker, radiation, surgery,
 * and survivorship summary aligned with HL7 mCODE, CodeX Radiation Therapy, and HL7 Genomics Reporting.
 *
 * Normative TypeScript definition of the JSON input encoded by `oncology-mcode.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/oncology-mcode/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition`,
 *   `http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: 1-byte version header (`0x01`), shared `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`,
 *   `<= 4096` uncompressed bytes), MSB-first compact bit-stream with exact integer radiation doses (`cGy`),
 *   packed enum tables (24 cancer sites, 20 biomarkers, 9 metastatic sites), max `4096` wire bytes
 * - Derived artifacts: when any systemic therapy regimen sets `immunotherapyAlert: true`, `shc_decode`
 *   deterministically synthesizes an active emergency FHIR `Flag` resource for immune-related adverse event
 *   (irAE) triage tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`
 * - Entry type: `OncologySummary` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with `shlink`,
 *   it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `OncologyDate` fields accept `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` calendar dates in `1900..=2155`.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" (never "no" or "negative").
 *   For `primaryCancer`, omitted `icd10Code` and `snomedCode` hydrate from the site's built-in terminology table
 *   (except `site: "other"`, which hydrates SNOMED `363346000` and omits ICD-10-CM when `icd10Code` is omitted).
 *   For `regimens[].immunotherapyAlert`, omission defaults to `false`.
 * - Built-in tables vs escapes: `primaryCancer.site` (`CancerSite | CodeableConcept`), `primaryCancer.bodySite`
 *   (`CodeableConcept`), `primaryCancer.laterality` (`Laterality | CodeableConcept`), `staging.stageGroup`
 *   (`StageGroup | CodeableConcept`), `biomarkers[].status` (`BiomarkerStatus | CodeableConcept`),
 *   `regimens[].intent` (`TherapyIntent | CodeableConcept`), `regimens[].statusReason`
 *   (`TherapyStopReason | CodeableConcept`), `radiation[].modality` (`RadiationModality | CodeableConcept`),
 *   and `surgeries[].margins` (`SurgicalMargins | CodeableConcept`) pack built-in enums into compact bit
 *   fields and accept any FHIR R4 `CodeableConcept` (`{ coding?: Coding[]; text?: string }`) as a lossless
 *   escape hatch (no synthetic URIs for text-only `{ text }` concepts). `metastaticSites[]` (9 built-in slugs
 *   + custom escape) and `biomarkers[].geneOrMarker` (20 built-in genes/markers + custom escape) store custom
 *   strings in the string pool and MUST NOT duplicate a built-in slug/name on the wire.
 * - Ordering & uniqueness: `metastaticSites` entries MUST be unique. Array order is preserved for `given`,
 *   `metastaticSites`, `biomarkers`, `regimens`, `radiation`, and `surgeries`. Empty optional arrays `[]`
 *   encode identically to omitting the field (except `patient.given`, which requires `1..=6` items).
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`).
 * - Unknown properties: Objects accept only the fields listed here; extra or duplicate keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": {
 *     "family": "Chen",
 *     "given": ["David"],
 *     "birthDate": "1957-04-18",
 *     "gender": "male"
 *   },
 *   "primaryCancer": {
 *     "site": "prostate",
 *     "histology": "Prostate acinar adenocarcinoma, Gleason 3+3 (Grade Group 1)",
 *     "diagnosisDate": "2025-09-12",
 *     "clinicalStatus": "active",
 *     "staging": {
 *       "stageGroup": "IA",
 *       "tCategory": "cT1c",
 *       "nCategory": "cN0",
 *       "mCategory": "cM0",
 *       "stagingKind": "clinical"
 *     }
 *   },
 *   "ecog": 0
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for an `oncology-mcode` card: portable oncology treatment, biomarker,
 * radiation, surgery, and survivorship summary.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) with sequential `fullUrl: "resource:N"` entries
 * covering `Patient` (`resource:0`), optional `Practitioner`/`Organization`, primary and secondary
 * `Condition`s, TNM Stage Group / ECOG / Karnofsky / Biomarker `Observation`s, systemic therapy
 * `MedicationStatement`s (with `codec-derived` emergency immunotherapy `Flag`s), and radiation /
 * surgical `Procedure`s.
 */
export interface OncologySummary {
  /**
   * Patient demographics mapped to FHIR R4 `Patient` (`mcode-cancer-patient`) at `resource:0`.
   */
  patient: OncologyPatient;
  /**
   * Optional primary oncologist and/or cancer center contact details.
   * Maps to `Practitioner` and/or `Organization` referenced by `Condition.recorder` and `Flag.author`.
   * Omitted: no `Practitioner` or `Organization` resource is emitted.
   */
  oncologist?: OncologistContact;
  /**
   * Primary cancer diagnosis, staging, and metastatic sites.
   * Maps to `Condition` (`mcode-primary-cancer-condition`), optional TNM `Observation`,
   * and secondary `Condition` resources.
   */
  primaryCancer: PrimaryCancer;
  /**
   * Optional Eastern Cooperative Oncology Group (ECOG) performance status grade (`0..=4`).
   * Maps to `Observation` (`mcode-ecog-performance-status`, `LOINC#89247-1`, `valueInteger`).
   * Omitted: not recorded.
   * @minimum 0
   * @maximum 4
   */
  ecog?: EcogScore;
  /**
   * Optional assessment date for `ecog` and/or `karnofsky` (`Observation.effectiveDateTime`).
   * Cross-field rule: MUST NOT be provided unless `ecog` or `karnofsky` is present.
   * Omitted: `effectiveDateTime` is omitted on performance status observations.
   */
  ecogDate?: OncologyDate;
  /**
   * Optional Karnofsky Performance Status score (`10..=100` in exact steps of `10`).
   * Maps to `Observation` (`mcode-karnofsky-performance-status`, `LOINC#89243-0`, `valueInteger`).
   * Omitted: not recorded.
   * @minimum 10
   * @maximum 100
   */
  karnofsky?: KarnofskyScore;
  /**
   * Optional somatic and molecular tumor biomarkers (`0..=24` entries, emitted in input order).
   * Each entry maps to a tumor marker / somatic variant `Observation` (`mcode-tumor-marker-test`).
   * Omitted or `[]`: no biomarker observations emitted.
   * @minItems 0
   * @maxItems 24
   */
  biomarkers?: BiomarkerResult[];
  /**
   * Optional systemic antineoplastic therapy regimens (`0..=12` entries, emitted in input order).
   * Each entry maps to a `MedicationStatement` (`mcode-cancer-related-medication-statement`);
   * entries with `immunotherapyAlert: true` also synthesize a `codec-derived` emergency `Flag`.
   * Omitted or `[]`: no therapy resources emitted.
   * @minItems 0
   * @maxItems 12
   */
  regimens?: SystemicRegimen[];
  /**
   * Optional radiation therapy courses (`0..=6` entries, emitted in input order).
   * Each entry maps to a `Procedure` (`mcode-radiotherapy-course-summary`, `SNOMED#1287742003`).
   * Omitted or `[]`: no radiation procedures emitted.
   * @minItems 0
   * @maxItems 6
   */
  radiation?: RadiationCourse[];
  /**
   * Optional cancer-related surgical procedures (`0..=6` entries, emitted in input order).
   * Each entry maps to a `Procedure` (`mcode-cancer-related-surgical-procedure`, `SNOMED#387713003`).
   * Omitted or `[]`: no surgical procedures emitted.
   * @minItems 0
   * @maxItems 6
   */
  surgeries?: CancerSurgery[];
  /**
   * Optional embedded SMART Health Link pointing to the full NGS genomics report, pathology PDF,
   * or tumor board records.
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`.
   */
  shlink?: ShLink;
}

/* ── Patient & header metadata ── */

/**
 * Patient identity mapped to FHIR R4 `Patient` (`mcode-cancer-patient`) at `resource:0`.
 */
export interface OncologyPatient {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 128
   * @example "Nakamura"
   */
  family: string;
  /**
   * Patient given (first/middle) names (`Patient.name[0].given`), `1..=6` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters (`< 0x20` or `0x7F`).
   * @minItems 1
   * @maxItems 6
   * @example ["Kenji"]
   */
  given: string[];
  /**
   * Patient date of birth (`Patient.birthDate`) as `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` in `1900..=2155`.
   */
  birthDate: OncologyDate;
  /**
   * Optional administrative gender (`Patient.gender`). Omitted: not recorded.
   */
  gender?: AdministrativeGender;
}

/**
 * Primary oncologist and/or cancer center contact details for emergency triage and care coordination.
 * Cross-field rule: at least one of `name`, `centerName`, or `phone` MUST be provided.
 */
export interface OncologistContact {
  /**
   * Oncologist display name (`Practitioner.name[0].text`), `1..=128` UTF-8 bytes.
   * Omitted: no `Practitioner` resource is emitted.
   * @maxLength 128
   * @example "Dr. Elena Vasquez, MD"
   */
  name?: string;
  /**
   * Cancer center or oncology clinic name (`Organization.name`), `1..=160` UTF-8 bytes.
   * Omitted: no named `Organization` is emitted.
   * @maxLength 160
   * @example "Pacific Thoracic Oncology Center"
   */
  centerName?: string;
  /**
   * Oncology clinic or 24-hour triage phone number (`Organization.telecom[0].value`, or
   * `Practitioner.telecom[0].value` when `centerName` is omitted), `1..=40` UTF-8 bytes.
   * Omitted: not recorded.
   * @maxLength 40
   * @example "+1-206-555-0148"
   */
  phone?: string;
}

/* ── Clinical payload structures ── */

/**
 * Primary cancer condition (`Condition` with profile `mcode-primary-cancer-condition`),
 * optional TNM staging, and optional metastatic sites.
 */
export interface PrimaryCancer {
  /**
   * Primary cancer site category (`5`-bit built-in enum of 23 major cancer sites + `"other"` escape)
   * or a full FHIR R4 `CodeableConcept` escape (`Condition.code`) for malignancies outside the built-in
   * table (e.g., carrying SNOMED CT, ICD-10-CM, and ICD-O-3 codings or text-only `{ text }`).
   * Built-in slugs supply default SNOMED CT, ICD-10-CM, and body-site codings when custom overrides are omitted.
   */
  site: CancerSite | CodeableConcept;
  /**
   * Optional explicit anatomic body site (`Condition.bodySite[0]`) as a FHIR R4 `CodeableConcept`
   * (e.g., SNOMED CT or ICD-O-3 topography coding and/or plain text).
   * When present, replaces the built-in site's default `Condition.bodySite[0]` coding/text while
   * preserving any `laterality` qualifier extension. Omitted: hydrates built-in site body structure when available.
   */
  bodySite?: CodeableConcept;
  /**
   * Optional specific ICD-10-CM diagnosis code (`Condition.code.coding[icd10].code`), `1..=16` UTF-8 bytes.
   * Overrides the site's built-in ICD-10-CM code (e.g., `"C34.11"` instead of default `"C34.90"`), or appends
   * an ICD-10-CM coding when `site` is a `CodeableConcept`.
   * Omitted: hydrates the site's built-in ICD-10-CM code (or omits ICD-10-CM when `site` is `"other"` or a `CodeableConcept`).
   * @maxLength 16
   * @example "C34.11"
   * @example "C50.412"
   */
  icd10Code?: string;
  /**
   * Optional specific SNOMED CT disorder code (`Condition.code.coding[snomed].code`), `1..=20` ASCII digits.
   * Overrides the site's built-in SNOMED CT code, or appends a SNOMED CT coding when `site` is a `CodeableConcept`.
   * Omitted: hydrates the site's built-in SNOMED CT code.
   * @maxLength 20
   * @example "254637007"
   */
  snomedCode?: SnomedCode;
  /**
   * Optional histology / morphology description (`Condition.code.text`), `1..=160` UTF-8 bytes.
   * Omitted: `Condition.code.text` uses the site's built-in clinical display name (or `site.text` when `site` is a `CodeableConcept`).
   * @maxLength 160
   * @example "Lung adenocarcinoma"
   * @example "Invasive ductal carcinoma, Grade 2"
   */
  histology?: string;
  /**
   * Optional anatomic laterality (`Condition.bodySite[0]` `mcode-laterality-qualifier` extension):
   * built-in `Laterality` slug or any FHIR R4 `CodeableConcept` escape.
   * Omitted: not recorded.
   */
  laterality?: Laterality | CodeableConcept;
  /**
   * Date of initial cancer diagnosis (`Condition.onsetDateTime`).
   */
  diagnosisDate: OncologyDate;
  /**
   * Current clinical status of the primary malignancy (`Condition.clinicalStatus`, full FHIR R4
   * `condition-clinical` ValueSet).
   */
  clinicalStatus: CancerClinicalStatus;
  /**
   * Optional AJCC TNM staging details.
   * Maps to `Condition.stage[0]` (referencing the TNM `Observation`) and a standalone
   * `Observation` (`mcode-tnm-stage-group`, `LOINC#21908-9` clinical or `LOINC#21902-2` pathologic).
   * Omitted: not recorded.
   */
  staging?: CancerStaging;
  /**
   * Optional distant metastatic sites (`0..=8` unique strings, each `1..=64` UTF-8 bytes).
   * Built-in slugs (`"bone"`, `"liver"`, `"brain"`, `"lung"`, `"adrenal"`, `"lymph-node"`,
   * `"pleura"`, `"peritoneum"`, `"skin"`) pack in 4 bits and hydrate ICD-10-CM + SNOMED CT codings;
   * any other string uses the custom escape + string pool.
   * Each entry emits a secondary `Condition` (`mcode-secondary-cancer-condition`, `SNOMED#128462008`).
   * @minItems 0
   * @maxItems 8
   * @example ["bone", "brain"]
   */
  metastaticSites?: MetastaticSite[];
}

/**
 * AJCC TNM or other cancer staging mapped to `Observation` (`mcode-tnm-stage-group`).
 */
export interface CancerStaging {
  /**
   * Overall stage group (`Observation.valueCodeableConcept`): built-in AJCC `StageGroup` slug
   * (hydrated with SNOMED CT coding) or a FHIR R4 `CodeableConcept` escape (e.g., `IA1`/`IA2`/`IA3`,
   * Ann Arbor/Lugano, R-ISS, FIGO, SCLC Limited/Extensive, or `{ text }`).
   */
  stageGroup: StageGroup | CodeableConcept;
  /**
   * Optional T (primary tumor) category (`Observation.component`, `LOINC#21905-5` clinical or
   * `LOINC#21899-0` pathologic), `1..=16` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 16
   * @example "cT2b"
   * @example "pT2"
   */
  tCategory?: string;
  /**
   * Optional N (regional lymph node) category (`Observation.component`, `LOINC#21906-3` clinical or
   * `LOINC#21900-6` pathologic), `1..=16` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 16
   * @example "cN2"
   * @example "pN0(sn)"
   */
  nCategory?: string;
  /**
   * Optional M (distant metastasis) category (`Observation.component`, `LOINC#21907-1` clinical or
   * `LOINC#21901-4` pathologic), `1..=16` UTF-8 bytes. Omitted: not recorded.
   * @maxLength 16
   * @example "cM1b"
   * @example "M0"
   */
  mCategory?: string;
  /**
   * Whether staging is clinical (`LOINC#21908-9`) or pathologic (`LOINC#21902-2`).
   */
  stagingKind: StagingKind;
  /**
   * Optional date of staging determination (`Observation.effectiveDateTime`). Omitted: not recorded.
   */
  stagingDate?: OncologyDate;
}

/**
 * Somatic genetic variant or molecular tumor biomarker result mapped to FHIR R4 `Observation`
 * (`mcode-tumor-marker-test`, `category = [laboratory, GE]`).
 */
export interface BiomarkerResult {
  /**
   * Gene symbol or biomarker identifier (`Observation.code.text` and optional HGNC `LOINC#48018-6`
   * component). Built-in markers (`"EGFR"`, `"ALK"`, `"KRAS"`, `"BRAF"`, `"BRCA1"`, `"BRCA2"`,
   * `"ERBB2/HER2"`, `"ER"`, `"PR"`, `"PD-L1"`, `"MSI"`, `"TMB"`, `"NTRK"`, `"ROS1"`, `"RET"`,
   * `"MET"`, `"PIK3CA"`, `"TP53"`, `"IDH1"`, `"MGMT"`) pack into 5 bits and hydrate specific LOINC
   * and HGNC codes; any custom string (`1..=64` UTF-8 bytes) uses the custom escape + string pool
   * with `LOINC#69548-6`.
   * @maxLength 64
   * @example "EGFR"
   * @example "PD-L1"
   */
  geneOrMarker: BuiltinBiomarker | (string & {});
  /**
   * Qualitative status or interpretation (`Observation.valueCodeableConcept`): built-in `BiomarkerStatus`
   * slug or any FHIR R4 `CodeableConcept` escape.
   */
  status: BiomarkerStatus | CodeableConcept;
  /**
   * Optional specific variant nomenclature (e.g., pHGVS) or quantitative/semi-quantitative readout
   * (`Observation.component` with `LOINC#48005-3`, `valueString`), `1..=80` UTF-8 bytes.
   * Omitted: not recorded.
   * @maxLength 80
   * @example "p.L858R (exon 21)"
   * @example "TPS 70%"
   * @example "14.2 mut/Mb"
   */
  variantOrValue?: string;
  /**
   * Optional biomarker assay / report date (`Observation.effectiveDateTime`). Omitted: not recorded.
   */
  testDate?: OncologyDate;
}

/**
 * Systemic antineoplastic therapy regimen mapped to FHIR R4 `MedicationStatement`
 * (`mcode-cancer-related-medication-statement`).
 */
export interface SystemicRegimen {
  /**
   * Regimen or drug name (`MedicationStatement.medicationCodeableConcept.text`), `1..=160` UTF-8 bytes.
   * @maxLength 160
   * @example "Osimertinib 80 mg PO daily"
   * @example "AC-T (Doxorubicin + Cyclophosphamide -> Paclitaxel)"
   */
  name: string;
  /**
   * Clinical intent of systemic therapy (`mcode-procedure-intent` extension): built-in `TherapyIntent`
   * slug or any FHIR R4 `CodeableConcept` escape.
   */
  intent: TherapyIntent | CodeableConcept;
  /**
   * Current regimen status (`MedicationStatement.status`, full FHIR R4 `medication-statement-status` ValueSet).
   */
  status: TherapyStatus;
  /**
   * Optional reason for stopping, holding, or not taking therapy (`MedicationStatement.statusReason[0]`):
   * built-in `TherapyStopReason` slug or any FHIR R4 `CodeableConcept` escape.
   * Omitted: `statusReason` is omitted.
   */
  statusReason?: TherapyStopReason | CodeableConcept;
  /**
   * Regimen start date (`MedicationStatement.effectivePeriod.start`).
   */
  startDate: OncologyDate;
  /**
   * Optional regimen end date (`MedicationStatement.effectivePeriod.end`). Omitted: ongoing or not recorded.
   */
  endDate?: OncologyDate;
  /**
   * Optional number of therapy cycles completed (`0..=99`; formatted into `MedicationStatement.note`).
   * Omitted: not recorded.
   * @minimum 0
   * @maximum 99
   */
  cyclesCompleted?: number;
  /**
   * Optional number of therapy cycles planned (`0..=99`; formatted into `MedicationStatement.note`).
   * Omitted: not recorded.
   * @minimum 0
   * @maximum 99
   */
  cyclesPlanned?: number;
  /**
   * Optional cumulative cardiotoxic exposure note (e.g., lifetime anthracycline dose in mg/m2),
   * `1..=160` UTF-8 bytes (`MedicationStatement.note`). Omitted: not recorded.
   * @maxLength 160
   * @example "Doxorubicin 240 mg/m2"
   */
  cumulativeCardiotoxicNote?: string;
  /**
   * Flags immune checkpoint inhibitor exposure for emergency irAE triage.
   * When `true`, `shc_decode` synthesizes an active `codec-derived` FHIR `Flag` resource
   * (`SNOMED#76334006`) warning emergency clinicians to evaluate for immune-related adverse events.
   * Omitted: defaults to `false`.
   */
  immunotherapyAlert?: boolean;
}

/**
 * Radiation therapy course summary mapped to FHIR R4 `Procedure`
 * (`mcode-radiotherapy-course-summary`, `SNOMED#1287742003`).
 */
export interface RadiationCourse {
  /**
   * Anatomic target volume or treatment site (`Procedure.bodySite[0].text`), `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "Left whole breast"
   * @example "Right temporal brain metastasis"
   */
  targetSite: string;
  /**
   * Radiation delivery modality (`mcode-radiotherapy-modality-and-technique` extension): built-in
   * `RadiationModality` slug or any FHIR R4 `CodeableConcept` escape.
   */
  modality: RadiationModality | CodeableConcept;
  /**
   * Total delivered radiation dose as an exact integer in centigray (`cGy`, `1..=50000`, where
   * `5000` = `50 Gy` and `5040` = `50.4 Gy`).
   * Maps to `mcode-radiotherapy-dose-delivered-to-volume` (`UCUM#cGy`) and exact decimal Gy in `Procedure.note`.
   * @minimum 1
   * @maximum 50000
   * @example 5000
   */
  totalDoseCgy: number;
  /**
   * Total number of radiation treatment fractions/sessions (`1..=100`).
   * Maps to `mcode-radiotherapy-sessions` (`valueUnsignedInt`).
   * @minimum 1
   * @maximum 100
   * @example 25
   */
  fractions: number;
  /**
   * Course start date (`Procedure.performedPeriod.start`).
   */
  startDate: OncologyDate;
  /**
   * Optional course end date (`Procedure.performedPeriod.end`).
   * Present: `Procedure.status = "completed"`. Omitted: `Procedure.status = "in-progress"`.
   */
  endDate?: OncologyDate;
}

/**
 * Cancer-related surgical procedure mapped to FHIR R4 `Procedure`
 * (`mcode-cancer-related-surgical-procedure`, `SNOMED#387713003`).
 */
export interface CancerSurgery {
  /**
   * Surgical procedure description (`Procedure.code.text`), `1..=160` UTF-8 bytes.
   * @maxLength 160
   * @example "Left breast lumpectomy with sentinel lymph node biopsy"
   */
  procedure: string;
  /**
   * Date of surgery (`Procedure.performedDateTime`).
   */
  date: OncologyDate;
  /**
   * Optional pathologic surgical margin status (`Procedure.outcome`): built-in `SurgicalMargins`
   * slug or any FHIR R4 `CodeableConcept` escape. Omitted: not recorded.
   */
  margins?: SurgicalMargins | CodeableConcept;
}

/* ── FHIR CodeableConcept escape hatch ── */

/**
 * A FHIR R4 `Coding` inside a `CodeableConcept` escape object.
 * Requires `system` and `code` (no synthetic URIs; for uncoded text use `{ text }` without `coding`).
 */
export interface Coding {
  /**
   * Canonical URI of the terminology code system (`1..=128` UTF-8 bytes, no ASCII control characters
   * or spaces). Common systems (`SNOMED CT`, `LOINC`, `ICD-10-CM`, `ICD-O-3`, `NCIt`, `RxNorm`, `CPT`)
   * pack into 3 bits on the wire; any other URI is stored verbatim in the string pool.
   * @maxLength 128
   * @example "http://snomed.info/sct"
   * @example "http://hl7.org/fhir/sid/icd-o-3"
   */
  system: string;
  /**
   * Code symbol within the code system (`1..=64` UTF-8 bytes, no ASCII control characters).
   * @maxLength 64
   * @example "1222749003"
   */
  code: string;
  /**
   * Optional human-readable display string (`1..=160` UTF-8 bytes, no ASCII control characters).
   * Preserved losslessly for offline rendering. Omitted: not recorded.
   * @maxLength 160
   * @example "Stage IA1"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch for concepts outside a built-in enum table.
 * Accepts `{ coding?: Coding[]; text?: string }`: when `coding` is provided it MUST contain `1..=4`
 * `Coding` entries, and at least one of `coding` or `text` MUST be provided.
 * Text-only concepts (`{ text }`) emit no synthetic URI or empty `coding` array.
 */
export interface CodeableConcept {
  /**
   * Optional array of `1..=4` terminology `Coding` entries.
   * Omitted when encoding a text-only concept (`{ text }`).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional plain-text representation (`1..=160` UTF-8 bytes, no ASCII control characters).
   * Omitted: not recorded.
   * @maxLength 160
   * @example "Lugano Stage IIE"
   */
  text?: string;
}

/* ── Coded concepts, enumerations & escapes ── */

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
 * Primary cancer site taxonomy (`23` high-frequency cancer sites + `"other"` escape).
 * Default SNOMED CT (`http://snomed.info/sct`) and ICD-10-CM (`http://hl7.org/fhir/sid/icd-10-cm`)
 * codings hydrate automatically unless overridden by `snomedCode` or `icd10Code`.
 */
export type CancerSite =
  /** Malignant neoplasm of breast (default ICD-10 `C50.9`). @code http://snomed.info/sct|254837009 */
  | "breast"
  /** Non-small cell lung cancer (default ICD-10 `C34.90`). @code http://snomed.info/sct|254637007 */
  | "lung-nsclc"
  /** Small cell carcinoma of lung (default ICD-10 `C34.90`). @code http://snomed.info/sct|254632001 */
  | "lung-sclc"
  /** Malignant neoplasm of colon/rectum (default ICD-10 `C18.9`). @code http://snomed.info/sct|363406005 */
  | "colorectal"
  /** Malignant tumor of prostate (default ICD-10 `C61`). @code http://snomed.info/sct|399068003 */
  | "prostate"
  /** Malignant melanoma (default ICD-10 `C43.9`). @code http://snomed.info/sct|372244006 */
  | "melanoma"
  /** Malignant tumor of pancreas (default ICD-10 `C25.9`). @code http://snomed.info/sct|363418001 */
  | "pancreatic"
  /** Malignant tumor of ovary (default ICD-10 `C56.9`). @code http://snomed.info/sct|363443007 */
  | "ovarian"
  /** Endometrial carcinoma (default ICD-10 `C54.1`). @code http://snomed.info/sct|254878006 */
  | "endometrial"
  /** Malignant tumor of urinary bladder (default ICD-10 `C67.9`). @code http://snomed.info/sct|399326009 */
  | "bladder"
  /** Primary malignant neoplasm of kidney (default ICD-10 `C64.9`). @code http://snomed.info/sct|93849006 */
  | "renal"
  /** Malignant tumor of thyroid gland (default ICD-10 `C73`). @code http://snomed.info/sct|363478007 */
  | "thyroid"
  /** Diffuse large B-cell lymphoma (default ICD-10 `C83.30`). @code http://snomed.info/sct|109979007 */
  | "lymphoma-dlbcl"
  /** Hodgkin lymphoma (default ICD-10 `C81.90`). @code http://snomed.info/sct|118599009 */
  | "lymphoma-hodgkin"
  /** Acute myeloid leukemia (default ICD-10 `C92.00`). @code http://snomed.info/sct|91861009 */
  | "leukemia-aml"
  /** Chronic lymphocytic leukemia (default ICD-10 `C91.10`). @code http://snomed.info/sct|51092000 */
  | "leukemia-cll"
  /** Multiple myeloma (default ICD-10 `C90.00`). @code http://snomed.info/sct|109989006 */
  | "myeloma"
  /** Glioblastoma multiforme (default ICD-10 `C71.9`). @code http://snomed.info/sct|393563007 */
  | "glioblastoma"
  /** Malignant tumor of head and/or neck (default ICD-10 `C76.0`). @code http://snomed.info/sct|255056009 */
  | "head-neck"
  /** Malignant tumor of stomach (default ICD-10 `C16.9`). @code http://snomed.info/sct|363349007 */
  | "gastric"
  /** Malignant tumor of esophagus (default ICD-10 `C15.9`). @code http://snomed.info/sct|363402007 */
  | "esophageal"
  /** Hepatocellular carcinoma (default ICD-10 `C22.0`). @code http://snomed.info/sct|109841003 */
  | "hepatocellular"
  /** Soft tissue sarcoma (default ICD-10 `C49.9`). @code http://snomed.info/sct|424413001 */
  | "sarcoma"
  /** Other malignant neoplastic disease (custom escape; provide `icd10Code`/`snomedCode`/`histology`). @code http://snomed.info/sct|363346000 */
  | "other";

/** Anatomic laterality qualifier (`http://snomed.info/sct`, mCODE `mcode-laterality-qualifier`). */
export type Laterality =
  /** Left side. @code http://snomed.info/sct|7771000 */
  | "left"
  /** Right side. @code http://snomed.info/sct|24028007 */
  | "right"
  /** Bilateral (both sides). @code http://snomed.info/sct|51440002 */
  | "bilateral"
  /** Midline / central structure. @code http://snomed.info/sct|260528009 */
  | "midline";

/**
 * Primary cancer clinical status (`http://terminology.hl7.org/CodeSystem/condition-clinical`,
 * complete FHIR R4 `required` ValueSet).
 */
export type CancerClinicalStatus =
  /** Active malignancy. @code http://terminology.hl7.org/CodeSystem/condition-clinical|active */
  | "active"
  /** Recurrent disease. @code http://terminology.hl7.org/CodeSystem/condition-clinical|recurrence */
  | "recurrence"
  /** Relapsed disease. @code http://terminology.hl7.org/CodeSystem/condition-clinical|relapse */
  | "relapse"
  /** Inactive disease. @code http://terminology.hl7.org/CodeSystem/condition-clinical|inactive */
  | "inactive"
  /** Disease in remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|remission */
  | "remission"
  /** Resolved / cured disease. @code http://terminology.hl7.org/CodeSystem/condition-clinical|resolved */
  | "resolved";

/** AJCC cancer stage group (`http://snomed.info/sct`). */
export type StageGroup =
  /** Stage 0 (in situ). @code http://snomed.info/sct|258214002 */
  | "0"
  /** Stage I. @code http://snomed.info/sct|258215001 */
  | "I"
  /** Stage IA. @code http://snomed.info/sct|261612004 */
  | "IA"
  /** Stage IB. @code http://snomed.info/sct|261613009 */
  | "IB"
  /** Stage II. @code http://snomed.info/sct|258219007 */
  | "II"
  /** Stage IIA. @code http://snomed.info/sct|261615002 */
  | "IIA"
  /** Stage IIB. @code http://snomed.info/sct|261616001 */
  | "IIB"
  /** Stage III. @code http://snomed.info/sct|258224005 */
  | "III"
  /** Stage IIIA. @code http://snomed.info/sct|261635004 */
  | "IIIA"
  /** Stage IIIB. @code http://snomed.info/sct|261636003 */
  | "IIIB"
  /** Stage IIIC. @code http://snomed.info/sct|261637007 */
  | "IIIC"
  /** Stage IV. @code http://snomed.info/sct|2640006 */
  | "IV"
  /** Stage IVA. @code http://snomed.info/sct|261643003 */
  | "IVA"
  /** Stage IVB. @code http://snomed.info/sct|261644009 */
  | "IVB"
  /** Stage unknown / occult. @code http://snomed.info/sct|261665006 */
  | "unknown";

/** Clinical vs pathologic TNM staging basis (`http://loinc.org`). */
export type StagingKind =
  /** Clinical staging (`Stage group.clinical Cancer`). @code http://loinc.org|21908-9 */
  | "clinical"
  /** Pathologic staging (`Stage group.pathology Cancer`). @code http://loinc.org|21902-2 */
  | "pathologic";

/**
 * Built-in distant metastatic site slugs (packed into 4 bits with SNOMED CT body-site and
 * ICD-10-CM secondary neoplasm codings).
 */
export type BuiltinMetastaticSite =
  /** Bone metastasis (ICD-10 `C79.51`). @code http://snomed.info/sct|272673000 */
  | "bone"
  /** Liver metastasis (ICD-10 `C78.7`). @code http://snomed.info/sct|10200004 */
  | "liver"
  /** Brain / CNS metastasis (ICD-10 `C79.31`). @code http://snomed.info/sct|12738006 */
  | "brain"
  /** Lung metastasis (ICD-10 `C78.00`). @code http://snomed.info/sct|39607008 */
  | "lung"
  /** Adrenal metastasis (ICD-10 `C79.70`). @code http://snomed.info/sct|23451007 */
  | "adrenal"
  /** Distant lymph node metastasis (ICD-10 `C77.9`). @code http://snomed.info/sct|59441001 */
  | "lymph-node"
  /** Pleural metastasis (ICD-10 `C78.2`). @code http://snomed.info/sct|3120008 */
  | "pleura"
  /** Peritoneal metastasis (ICD-10 `C78.6`). @code http://snomed.info/sct|15425007 */
  | "peritoneum"
  /** Cutaneous metastasis (ICD-10 `C79.2`). @code http://snomed.info/sct|39937001 */
  | "skin";

/**
 * Metastatic site string: either one of the 9 built-in slugs or a custom UTF-8 string
 * (`1..=64` UTF-8 bytes).
 * @maxLength 64
 */
export type MetastaticSite = BuiltinMetastaticSite | (string & {});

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
export type KarnofskyScore =
  /** Moribund; fatal processes progressing rapidly. */
  | 10
  /** Very sick; hospital admission necessary. */
  | 20
  /** Severely disabled; hospital admission indicated. */
  | 30
  /** Disabled; requires special care and assistance. */
  | 40
  /** Requires considerable assistance and frequent medical care. */
  | 50
  /** Requires occasional assistance; able to care for most personal needs. */
  | 60
  /** Cares for self; unable to carry on normal activity or active work. */
  | 70
  /** Normal activity with effort; some signs or symptoms of disease. */
  | 80
  /** Able to carry on normal activity; minor signs or symptoms. */
  | 90
  /** Normal; no complaints; no evidence of disease. */
  | 100;

/**
 * Built-in oncology molecular biomarkers and driver genes (packed into 5 bits and hydrated
 * with HGNC gene IDs and specific LOINC observation codes).
 */
export type BuiltinBiomarker =
  /** Epidermal growth factor receptor (`HGNC:3236`). @code http://loinc.org|69548-6 */
  | "EGFR"
  /** Anaplastic lymphoma kinase (`HGNC:427`). @code http://loinc.org|69548-6 */
  | "ALK"
  /** KRAS proto-oncogene (`HGNC:6407`). @code http://loinc.org|69548-6 */
  | "KRAS"
  /** B-Raf proto-oncogene (`HGNC:1097`). @code http://loinc.org|69548-6 */
  | "BRAF"
  /** BRCA1 DNA repair associated (`HGNC:1100`). @code http://loinc.org|69548-6 */
  | "BRCA1"
  /** BRCA2 DNA repair associated (`HGNC:1101`). @code http://loinc.org|69548-6 */
  | "BRCA2"
  /** ERBB2 / HER2 receptor (`HGNC:3430`). @code http://loinc.org|48676-1 */
  | "ERBB2/HER2"
  /** Estrogen receptor (`HGNC:3467`). @code http://loinc.org|85337-4 */
  | "ER"
  /** Progesterone receptor (`HGNC:8910`). @code http://loinc.org|85339-0 */
  | "PR"
  /** Programmed death-ligand 1 (`HGNC:17635`). @code http://loinc.org|85147-7 */
  | "PD-L1"
  /** Microsatellite instability. @code http://loinc.org|81695-9 */
  | "MSI"
  /** Tumor mutational burden. @code http://loinc.org|94076-7 */
  | "TMB"
  /** Neurotrophic receptor tyrosine kinase (`HGNC:8031`). @code http://loinc.org|69548-6 */
  | "NTRK"
  /** ROS1 proto-oncogene (`HGNC:10261`). @code http://loinc.org|69548-6 */
  | "ROS1"
  /** RET proto-oncogene (`HGNC:9967`). @code http://loinc.org|69548-6 */
  | "RET"
  /** MET proto-oncogene (`HGNC:7029`). @code http://loinc.org|69548-6 */
  | "MET"
  /** Phosphatidylinositol-4,5-bisphosphate 3-kinase (`HGNC:8975`). @code http://loinc.org|69548-6 */
  | "PIK3CA"
  /** Tumor protein p53 (`HGNC:11998`). @code http://loinc.org|69548-6 */
  | "TP53"
  /** Isocitrate dehydrogenase 1 (`HGNC:5382`). @code http://loinc.org|69548-6 */
  | "IDH1"
  /** O-6-methylguanine-DNA methyltransferase (`HGNC:7059`). @code http://loinc.org|69548-6 */
  | "MGMT";

/** Qualitative biomarker / somatic variant status (`Observation.valueCodeableConcept`). */
export type BiomarkerStatus =
  /** Positive / expressed. @code http://loinc.org|LA6576-8 */
  | "positive"
  /** Negative / not expressed. @code http://loinc.org|LA6577-6 */
  | "negative"
  /** Gene amplification present. @code http://snomed.info/sct|405825005 */
  | "amplified"
  /** Pathogenic or actionable mutation detected. @code http://loinc.org|LA9633-4 */
  | "mutated"
  /** Oncogenic gene fusion / rearrangement detected. @code http://snomed.info/sct|444729009 */
  | "fusion"
  /** High level (e.g., MSI-H, TMB-H, high PD-L1). @code http://loinc.org|LA6626-1 */
  | "high"
  /** Low level (e.g., HER2-low, TMB-L). @code http://loinc.org|LA6627-9 */
  | "low"
  /** Equivocal / indeterminate result. @code http://loinc.org|LA11884-6 */
  | "equivocal"
  /** Variant or alteration not detected. @code http://loinc.org|LA9634-2 */
  | "not-detected"
  /** Wild-type / non-mutated reference sequence. @code http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl|C62195 */
  | "wild-type"
  /** Promoter / gene methylation detected (e.g., MGMT methylated). @code http://loinc.org|LA6576-8 */
  | "methylated"
  /** Promoter / gene unmethylated (e.g., MGMT unmethylated). @code http://loinc.org|LA6577-6 */
  | "unmethylated"
  /** Microsatellite stable (MSS). @code http://loinc.org|LA14122-8 */
  | "mss"
  /** Deficient DNA mismatch repair (dMMR). @code http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl|C136712 */
  | "dmmr"
  /** Proficient DNA mismatch repair (pMMR). @code http://snomed.info/sct|17621005 */
  | "pmmr";

/** Systemic therapy procedure intent (`http://snomed.info/sct`, mCODE `mcode-procedure-intent`). */
export type TherapyIntent =
  /** Curative intent. @code http://snomed.info/sct|373808002 */
  | "curative"
  /** Adjuvant (post-operative) intent. @code http://snomed.info/sct|373846009 */
  | "adjuvant"
  /** Neoadjuvant (pre-operative) intent. @code http://snomed.info/sct|373847000 */
  | "neoadjuvant"
  /** Palliative / non-curative disease control intent. @code http://snomed.info/sct|363676003 */
  | "palliative"
  /** Maintenance therapy intent. @code http://snomed.info/sct|399707004 */
  | "maintenance";

/**
 * Systemic therapy regimen status (`http://hl7.org/fhir/CodeSystem/medication-statement-status`,
 * complete FHIR R4 `required` ValueSet for `MedicationStatement.status`).
 */
export type TherapyStatus =
  /** Currently receiving therapy. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** Completed planned course. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** Record entered in error. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|entered-in-error */
  | "entered-in-error"
  /** Intended / planned therapy not yet started. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
  | "intended"
  /** Therapy stopped prior to planned completion. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
  | "stopped"
  /** Therapy temporarily held / paused. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|on-hold */
  | "on-hold"
  /** Status unknown. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|unknown */
  | "unknown"
  /** Therapy not taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|not-taken */
  | "not-taken";

/**
 * Built-in systemic therapy stop / hold reason (`MedicationStatement.statusReason[0]`, SNOMED CT).
 * Pair with `statusReason: TherapyStopReason | CodeableConcept` for custom or coded reasons.
 */
export type TherapyStopReason =
  /** Discontinued or held due to adverse reaction / toxicity. @code http://snomed.info/sct|281647001 */
  | "toxicity"
  /** Discontinued due to disease progression / clinical worsening. @code http://snomed.info/sct|271299001 */
  | "progression"
  /** Discontinued or declined by patient preference. @code http://snomed.info/sct|182895007 */
  | "patient-preference"
  /** Completed planned treatment protocol. @code http://snomed.info/sct|182992009 */
  | "completed-protocol"
  /** Temporarily held / paused for surgery or procedure. @code http://snomed.info/sct|385655000 */
  | "surgical-pause";

/** Radiation delivery modality (`http://snomed.info/sct`, CodeX RT `mcode-radiotherapy-modality`). */
export type RadiationModality =
  /** External beam photon radiation therapy (IMRT / VMAT / 3D-CRT). @code http://snomed.info/sct|1156506007 */
  | "external-beam-imrt"
  /** Stereotactic body radiation therapy / radiosurgery (SBRT / SRS). @code http://snomed.info/sct|445432005 */
  | "sbrt"
  /** External beam proton therapy. @code http://snomed.info/sct|10611004 */
  | "proton"
  /** Internal brachytherapy. @code http://snomed.info/sct|152198000 */
  | "brachytherapy"
  /** Systemic radiopharmaceutical / radionuclide therapy. @code http://snomed.info/sct|399315003 */
  | "radiopharmaceutical";

/** Pathologic surgical resection margin status (`http://snomed.info/sct`, `Procedure.outcome`). */
export type SurgicalMargins =
  /** Clear margins — no residual tumor (R0). @code http://snomed.info/sct|55182004 */
  | "r0-clear"
  /** Microscopic residual tumor at margin (R1). @code http://snomed.info/sct|55183009 */
  | "r1-microscopic"
  /** Macroscopic residual tumor (R2). @code http://snomed.info/sct|396494001 */
  | "r2-macroscopic"
  /** Margin status unknown / not assessable. @code http://snomed.info/sct|261665006 */
  | "unknown";

/* ── Embedded SMART Health Link ── */

/**
 * Optional embedded SMART Health Link carried alongside the FHIR `Bundle` in card contents
 * (`{"bundle": <Bundle>, "shlink": <ShLink>}`) via `shc2-codec-kit::shlink`.
 */
export interface ShLink {
  /**
   * Manifest or JWE URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * Leading `"https://"` is elided to a 1-bit flag on the wire.
   * @maxLength 512
   * @example "https://lab.smarthealth.cards/demo-shl/oncology-ngs-full.jwe"
   */
  url: string;
  /**
   * Exact 43-character unpadded base64url encoding of the 32-byte symmetric decryption key
   * (packed as 32 raw bytes outside the string pool; trailing 2 pad bits MUST be zero).
   * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
   */
  key: Base64UrlKey32;
  /**
   * Optional expiration timestamp as UNIX epoch seconds (`0..=2^53 - 1`, ULEB128 on wire).
   * Omitted: no expiration encoded.
   * @minimum 0
   * @example 1800000000
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, and `"LP"` pack into 2 bits).
   * Omitted: not recorded.
   * @maxLength 16
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable label (`1..=128` UTF-8 bytes). Omitted: not recorded.
   * @maxLength 128
   * @example "Full NGS Genomics & Tumor Board Packet"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * Calendar date in `1900..=2155` formatted as `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`.
 * Packed into 10, 14, or 18 bits on the wire with strict Gregorian calendar validation.
 * @example "2025-11-14"
 * @example "2026-02"
 * @example "2024"
 */
export type OncologyDate = string;

/**
 * SNOMED CT concept identifier (`1..=20` ASCII digits, `http://snomed.info/sct`).
 * @maxLength 20
 * @example "254637007"
 */
export type SnomedCode = string;

/**
 * Canonical 43-character unpadded base64url string encoding 32 raw key bytes.
 * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
 */
export type Base64UrlKey32 = string;
