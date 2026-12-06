/**
 * pgx-cpic model: 14-gene CPIC pharmacogenomics diplotype panel with deterministic phenotype & drug-gene alert expansion.
 *
 * Normative TypeScript definition of the JSON input encoded by `pgx-cpic.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/pgx-cpic/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (`http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomics-report`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: 14-bit tested-gene mask + bit 15 custom-gene escape sentinel (`0x8000`) +
 *   LSB-first `2..=5`-bit diplotype codes over an embedded CPIC 2026-03 allele/guideline snapshot,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes) for names,
 *   custom escape diplotypes, and custom escaped genes (`CodeableConcept`), max `4096` wire bytes
 * - Derived artifacts: predicted phenotype `Observation` (`id: "pheno-<slug>"`, `LOINC#53040-2`) for every
 *   tested gene and actionable CPIC drug-gene `DetectedIssue` alerts (`id: "alert-<1..A>"`, `v3-ActCode#DRG`)
 *   deterministically synthesized on decode and tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` (with
 *   `[CPIC guideline snapshot 2026-03 (immutable codec table)]` appended to `DetectedIssue.detail`)
 * - Entry type: `PgxPanel` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with `shlink`,
 *   it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `testDate` and `patient.birthDate` are ISO calendar dates `YYYY-MM-DD` in
 *   `1900-01-01..=2079-06-06` (`u16` day offset `0..=65535` since `1900-01-01`).
 * - Absence vs explicit values: Omitted genes in `results` mean "not tested" (never "normal").
 *   An empty `patient` object `{}` is valid and emits bare `{"resourceType":"Patient","id":"0"}` at
 *   `resource:0`. Omitted `lab` emits no `Organization` resource and omits `performer`.
 * - Built-in genes & diplotypes vs escapes: Built-in genes (`PgxGene`) with diplotypes matching their
 *   CPIC table pack into `2..=5` bits, emit `https://cpicpgx.org/diplotype` codings, and hydrate
 *   predicted phenotypes + CPIC drug-gene alerts. Any non-built-in `diplotype` string (`1..=64` UTF-8
 *   bytes) uses the gene's escape code + string pool and decodes as text-only genotype + `Indeterminate`
 *   (`LOINC#LA11884-6`) phenotype with zero alerts. Non-built-in genes (e.g., `HLA-A*31:01`, `CYP2B6`,
 *   `RYR1`, `MT-RNR1`) use a FHIR R4 `CodeableConcept` on `results[].gene` (`1..=16` custom genes per
 *   panel), emit exact FHIR Genomics Reporting `Observation`s (`LOINC#48018-6` gene component +
 *   lossless `diplotype` text), and decode as `Indeterminate` with zero derived CPIC alerts.
 * - Ordering & uniqueness: Input order of `results` is free for built-in genes (canonicalized on
 *   encode into fixed gene index order `0..=13`); custom `CodeableConcept` genes follow built-in
 *   genes in exact input order. Duplicate built-in genes, duplicate custom `CodeableConcept` genes,
 *   and duplicate object keys are rejected.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`).
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": { "family": "Okafor", "given": ["Marcus"], "birthDate": "1959-11-03" },
 *   "lab": { "name": "Heartland Precision Diagnostics" },
 *   "testDate": "2026-05-01",
 *   "results": [
 *     { "gene": "CYP2C19", "diplotype": "*1/*17" },
 *     { "gene": "CYP2C9", "diplotype": "*1/*3" },
 *     { "gene": "VKORC1", "diplotype": "A/A" }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `pgx-cpic` card: tested pharmacogene diplotype calls from 1–14 core
 * CPIC pharmacogenes, with patient demographics, optional testing laboratory, and optional
 * embedded SMART Health Link.
 *
 * Maps to a FHIR R4 Genomics Reporting `Bundle` (`type: "collection"`) containing `Patient`
 * (`resource:0`), optional `Organization` (`resource:1`), `DiagnosticReport` (`id: "pgx-report"`,
 * `LOINC#51969-4`), per-gene genotype `Observation` (`LOINC#84413-4`) + `codec-derived` phenotype
 * `Observation` (`LOINC#53040-2`), and `codec-derived` CPIC `DetectedIssue` alerts.
 */
export interface PgxPanel {
  /**
   * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
   * Required object; `{}` (all properties omitted) is valid and emits bare `{"resourceType":"Patient","id":"0"}`.
   */
  patient: PgxPatient;
  /**
   * Optional performing genomics laboratory (`Organization` at `resource:1`, referenced by
   * `DiagnosticReport.performer` and `Observation.performer`). Omitted: no `Organization` emitted.
   */
  lab?: PgxLab;
  /**
   * Laboratory test / report date (`DiagnosticReport.effectiveDateTime`, `Observation.effectiveDateTime`,
   * and `DetectedIssue.identifiedDateTime`) as `YYYY-MM-DD` in `1900-01-01..=2079-06-06`.
   */
  testDate: PgxDate;
  /**
   * Tested pharmacogene diplotype calls (`1..=30` entries: up to 14 built-in CPIC genes plus up to
   * 16 custom `CodeableConcept` escaped genes; at least one gene is required).
   * Cross-field rules:
   * - Each `gene` (built-in `PgxGene` or custom `CodeableConcept`) MUST be unique within `results`.
   * - Built-in genes are canonicalized on encode into fixed gene index order `0..=13`; custom
   *   `CodeableConcept` genes follow in input order.
   * @minItems 1
   * @maxItems 30
   */
  results: PgxGeneResult[];
  /**
   * Optional embedded SMART Health Link pointing to the full laboratory report or
   * post-quantum provenance bundle.
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`.
   */
  shlink?: ShLink;
}

/* ── Patient & header metadata ── */

/**
 * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
 */
export interface PgxPatient {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 128
   * @example "Vance"
   */
  family?: string;
  /**
   * Patient given (first/middle) names (`Patient.name[0].given`), `1..=8` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters (`< 0x20` or `0x7F`).
   * Omitted: not recorded (empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 8
   */
  given?: string[];
  /**
   * Patient date of birth (`Patient.birthDate`) as `YYYY-MM-DD` in `1900-01-01..=2079-06-06`.
   * Omitted: not recorded.
   */
  birthDate?: PgxDate;
}

/**
 * Performing clinical genomics laboratory mapped to FHIR R4 `Organization` at `resource:1`.
 */
export interface PgxLab {
  /**
   * Laboratory display name (`Organization.name`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Required whenever `lab` is present.
   * @maxLength 128
   * @example "Meridian Clinical Genomics Lab"
   */
  name: string;
}

/* ── Clinical payload structures ── */

/**
 * One tested pharmacogene call. Emits a pair of FHIR R4 `Observation` resources:
 * - Source genotype (`id: "geno-<slug>"`, `LOINC#84413-4`) with gene-studied component `LOINC#48018-6` (HGNC).
 * - Synthesized phenotype (`id: "pheno-<slug>"`, `LOINC#53040-2`, tagged `codec-derived`, `derivedFrom` genotype).
 */
export interface PgxGeneResult {
  /**
   * Tested pharmacogene (unique within `PgxPanel.results`).
   * Accepts a compact built-in `PgxGene` keyword (0 extra bits, full CPIC phenotype/alert expansion)
   * or a FHIR R4 `CodeableConcept` escape for any other gene (e.g., `HLA-A*31:01`, `CYP2B6`,
   * `RYR1`, `MT-RNR1`), mapped verbatim to the `LOINC#48018-6` gene-studied component.
   */
  gene: PgxGene | CodeableConcept;
  /**
   * Star-allele diplotype, SNP genotype, or locus call (`1..=64` UTF-8 bytes, no ASCII control
   * characters). Values matching the gene's built-in CPIC table (e.g., `"*1/*2"`, `"*2/*2"`,
   * `"G/A"`, `"positive"`, `"deficient"`) pack into `2..=5` bits and expand into CPIC phenotypes
   * and drug-gene alerts; any other string is stored as a UTF-8 escape in the string pool and
   * decodes with text-only genotype + `Indeterminate` (`LOINC#LA11884-6`) phenotype and zero alerts.
   * @maxLength 64
   * @example "*1/*17"
   * @example "A/A"
   * @example "positive"
   */
  diplotype: string;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Standard FHIR R4 `Coding` carried inside a `CodeableConcept` escape hatch on `PgxGeneResult.gene`.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * Never invent fake code-system URIs; use `{ text }` on `CodeableConcept` when no real
 * terminology system applies (or `http://www.genenames.org/geneId` with real HGNC IDs), and
 * preserve offline-readable `display` whenever available.
 */
export interface Coding {
  /**
   * CodeSystem URI (e.g., `"http://www.genenames.org/geneId"`), `1..=128` UTF-8 bytes,
   * no ASCII control characters.
   * @maxLength 128
   * @example "http://www.genenames.org/geneId"
   */
  system?: string;
  /**
   * Concept code within `system` (e.g., `"HGNC:2615"`), `1..=64` UTF-8 bytes,
   * no ASCII control characters.
   * @maxLength 64
   * @example "HGNC:2615"
   */
  code?: string;
  /**
   * Human-readable offline display label (e.g., `"CYP2B6"`), `1..=128` UTF-8 bytes,
   * no ASCII control characters.
   * @maxLength 128
   * @example "CYP2B6"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on `PgxGeneResult.gene` for
 * pharmacogenes outside the 14 built-in CPIC genes (e.g., `HLA-A*31:01`, `CYP2B6`, `RYR1`,
 * `MT-RNR1`, `CACNA1S`, `IFNL3`, `CYP4F2`).
 *
 * Cross-field rules:
 * - At least one of non-empty `coding` (`1..=4` entries) or non-empty `text` MUST be supplied.
 * - MUST NOT canonically duplicate one of the 14 built-in `PgxGene` keywords.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present; omit when absent).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional human-readable gene/allele label preserved offline (`1..=128` UTF-8 bytes,
   * no ASCII control characters).
   * @maxLength 128
   * @example "HLA-A*31:01"
   */
  text?: string;
}

/**
 * The 14 core CPIC pharmacogenes supported by `pgx-cpic`, listed in canonical wire index order (`0..=13`).
 * Each gene maps to `Observation.component` (`LOINC#48018-6`) with an HGNC coding
 * (`http://www.genenames.org/geneId`).
 */
export type PgxGene =
  /** Index 0 · `CYP2C19` (4 bits: 15 built-in diplotypes + escape 15). @code http://www.genenames.org/geneId|HGNC:2621 */
  | "CYP2C19"
  /** Index 1 · `CYP2D6` (5 bits: 31 built-in diplotypes + escape 31). @code http://www.genenames.org/geneId|HGNC:2625 */
  | "CYP2D6"
  /** Index 2 · `CYP2C9` (4 bits: 15 built-in diplotypes + escape 15). @code http://www.genenames.org/geneId|HGNC:2623 */
  | "CYP2C9"
  /** Index 3 · `VKORC1` (2 bits: 3 built-in genotypes `G/G`, `G/A`, `A/A` + escape 3). @code http://www.genenames.org/geneId|HGNC:23663 */
  | "VKORC1"
  /** Index 4 · `SLCO1B1` (4 bits: 15 built-in diplotypes + escape 15). @code http://www.genenames.org/geneId|HGNC:10959 */
  | "SLCO1B1"
  /** Index 5 · `DPYD` (4 bits: 15 built-in diplotypes + escape 15). @code http://www.genenames.org/geneId|HGNC:3012 */
  | "DPYD"
  /** Index 6 · `TPMT` (4 bits: 15 built-in diplotypes + escape 15). @code http://www.genenames.org/geneId|HGNC:12014 */
  | "TPMT"
  /** Index 7 · `NUDT15` (3 bits: 7 built-in diplotypes + escape 7). @code http://www.genenames.org/geneId|HGNC:23063 */
  | "NUDT15"
  /** Index 8 · `UGT1A1` (3 bits: 7 built-in diplotypes + escape 7). @code http://www.genenames.org/geneId|HGNC:12530 */
  | "UGT1A1"
  /** Index 9 · `CYP3A5` (3 bits: 7 built-in diplotypes + escape 7). @code http://www.genenames.org/geneId|HGNC:2638 */
  | "CYP3A5"
  /** Index 10 · `HLA-B*57:01` (HGNC symbol `HLA-B`; 2 bits: `negative`/`positive` + escape 2). @code http://www.genenames.org/geneId|HGNC:4932 */
  | "HLA-B*57:01"
  /** Index 11 · `HLA-B*58:01` (HGNC symbol `HLA-B`; 2 bits: `negative`/`positive` + escape 2). @code http://www.genenames.org/geneId|HGNC:4932 */
  | "HLA-B*58:01"
  /** Index 12 · `HLA-B*15:02` (HGNC symbol `HLA-B`; 2 bits: `negative`/`positive` + escape 2). @code http://www.genenames.org/geneId|HGNC:4932 */
  | "HLA-B*15:02"
  /** Index 13 · `G6PD` (2 bits: 3 built-in calls `normal`/`deficient`/`variable` + escape 3). @code http://www.genenames.org/geneId|HGNC:4057 */
  | "G6PD";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload carried alongside the pharmacogenomics panel in card contents
 * (`{"bundle": <Bundle>, "shlink": <ShLink>}`) to reference the full laboratory report or
 * post-quantum signature manifest.
 */
export interface ShLink {
  /**
   * Manifest URL for the SMART Health Link (`1..=512` UTF-8 bytes, no ASCII control characters).
   * On the wire, a leading `"https://"` followed by at least one byte is stripped into a 1-bit
   * header flag automatically.
   * @maxLength 512
   * @example "https://labs.meridian-genomics.example/shl/pgx-2026-vance-mldsa65"
   */
  url: string;
  /**
   * Base64url-encoded 32-byte AES-256-GCM decryption key (`1..=64` UTF-8 bytes, no ASCII control
   * characters). Canonical 43-character unpadded base64url encodings of 32 bytes pack directly as
   * 32 raw bytes outside the string pool.
   * @maxLength 64
   */
  key: Base64UrlKey;
  /**
   * Optional Unix epoch expiration timestamp in whole seconds (`0..=9007199254740991`,
   * JavaScript safe integer range). Omitted: no expiration advertised.
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1807574400
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 header bits without using the string pool).
   * Omitted: no flags set.
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=80` UTF-8 bytes, no ASCII control characters).
   * Omitted: no label set.
   * @maxLength 80
   * @example "Full 14-Gene PGx Lab Report & ML-DSA-65 Signature"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * ISO 8601 calendar date `YYYY-MM-DD` (valid Gregorian date in `1900-01-01..=2079-06-06`,
 * encoded as `u16` day offset `0..=65535` from `1900-01-01`).
 * @example "2026-05-01"
 */
export type PgxDate = string;

/**
 * Base64url-encoded AES-256-GCM symmetric key (`1..=64` UTF-8 bytes; typically 43 unpadded
 * base64url characters representing 32 random bytes).
 * @maxLength 64
 * @example "cGd4LWNwaWMtMjAyNi1zaGwtbWwtZHNhLTY1LWtleSE"
 */
export type Base64UrlKey = string;

/**
 * Non-negative Unix epoch timestamp in whole seconds (`0..=9007199254740991`).
 * @minimum 0
 * @maximum 9007199254740991
 * @example 1807574400
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * FHIR R4 `DetectedIssue.severity` (`http://hl7.org/fhir/detectedissue-severity`) assigned to
 * deterministically expanded CPIC drug-gene alerts.
 *
 * **Not accepted as codec input** — used by `CpicDrugAlert` and host clinical-table helpers.
 */
export type PgxSeverity =
  /** High clinical risk (e.g., avoid drug / contraindicated due to severe toxicity or treatment failure). @code http://hl7.org/fhir/detectedissue-severity|high */
  | "high"
  /** Moderate clinical risk (e.g., dose reduction, therapeutic drug monitoring, or alternative therapy). @code http://hl7.org/fhir/detectedissue-severity|moderate */
  | "moderate"
  /** Low clinical risk (e.g., minor dose adjustment or heightened monitoring). @code http://hl7.org/fhir/detectedissue-severity|low */
  | "low";

/**
 * One deterministic CPIC drug-gene clinical alert rule embedded in the codec's immutable
 * 2026-03 guideline table (`cpic.rs` / `test-helpers.ts`).
 *
 * **Not accepted as codec input.** Synthesized on decode into `DetectedIssue` resources
 * tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`.
 */
export interface CpicDrugAlert {
  /** Alert severity mapped to `DetectedIssue.severity`. */
  severity: PgxSeverity;
  /** RxNorm concept unique identifier (`http://www.nlm.nih.gov/research/umls/rxnorm`). */
  rxnorm: string;
  /** Generic medication name (`DetectedIssue.implicated[0].display` and `evidence[0].code[1].text`). */
  drug: string;
  /** Clinical pharmacological implication included in `DetectedIssue.detail`. */
  implication: string;
  /** Actionable CPIC prescribing recommendation mapped to `DetectedIssue.mitigation[0].action.text`. */
  recommendation: string;
}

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
  /** Canonical HGNC identifier (`HGNC:*`) in `http://www.genenames.org/geneId`. */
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
