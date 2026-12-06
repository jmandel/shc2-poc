# `pgx-cpic` FHIR R4 Mapping

> Standing: Normative · FHIR mapping

This document specifies the deterministic FHIR R4 Genomics Reporting `Bundle` and optional embedded-link card contents emitted by `pgx-cpic`'s `shc_decode` (source: `rust/core/src/bundle.rs`, `cpic.rs`).

## 1. Output Contract

`shc_decode` emits minified UTF-8 JSON with fixed key order and zero floating-point formatting:

- **Without `shlink`:** a bare FHIR R4 `Bundle` (`{"resourceType":"Bundle","type":"collection","entry":[...]}`).
- **With `shlink`:** a card contents object `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`.

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), and every internal reference uses `"resource:N"`.

## 2. Bundle Entries

Let `hasLab` be `1` when `lab` is present and `0` otherwise, `reportIdx = 1 + hasLab`, `obsBase = reportIdx + 1`, and `G = G_builtin + G_custom` be the total number of tested genes (built-in genes ordered canonically by index `0..=13`, followed by custom `CodeableConcept` genes in input order `1..=G_custom`).

| Entry `fullUrl` | Resource | `id` | `codec-derived` tag? |
|---|---|---|---|
| `resource:0` | `Patient` | `"0"` | No |
| `resource:1` *(optional)* | `Organization` | `"1"` | No |
| `resource:<reportIdx>` | `DiagnosticReport` | `"pgx-report"` | No |
| `resource:<obsBase + 2*ti>` | `Observation` (Genotype/Diplotype for tested gene `ti`) | `"geno-<slug>"` or `"geno-custom-<1..K>"` | No |
| `resource:<obsBase + 2*ti + 1>` | `Observation` (Predicted Phenotype for tested gene `ti`) | `"pheno-<slug>"` or `"pheno-custom-<1..K>"` | **Yes** |
| `resource:<obsBase + 2*G + a>` | `DetectedIssue` (CPIC Alert `a = 0..A-1`) | `"alert-<a+1>"` | **Yes** |

### 2.1 `Patient` (`resource:0`) and Optional `Organization` (`resource:1`)

- `Patient`: `id: "0"`, optional `name: [{ family?, given? }]`, optional `birthDate` (`YYYY-MM-DD`).
- `Organization` (only when `lab` is present): `id: "1"`, `name: lab.name`.

### 2.2 `DiagnosticReport` (`id: "pgx-report"`)

- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0074","code":"GE","display":"Genetics"}]}]`
- `code`: `{"coding":[{"system":"http://loinc.org","code":"51969-4","display":"Genetic analysis report"}],"text":"CPIC Pharmacogenomics Diplotype Panel"}`
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: `"<testDate>"` (`YYYY-MM-DD`)
- `performer`: `[{"reference":"resource:1"}]` *(only when `lab` is present)*
- `result[]`: alternating `{"reference":"resource:<genoRef>"}`, `{"reference":"resource:<phenoRef>"}` for every tested gene `ti = 0..G-1`
- `conclusion`: `"<G> CPIC pharmacogenes analyzed; <total> actionable CPIC drug-gene alerts (<high> high, <moderate> moderate, <low> low)."`

### 2.3 Genotype `Observation` (`id: "geno-<slug>"`)

- `status`: `"final"`
- `category`: `[laboratory (observation-category), GE (v2-0074)]`
- `code`: LOINC `84413-4` (*Genotype display name*)
- `subject`: `{"reference":"resource:0"}`, `effectiveDateTime`: `"<testDate>"`, optional `performer`: `[{"reference":"resource:1"}]`
- `valueCodeableConcept`:
  - For built-in diplotypes on built-in genes: `coding: [{"system":"https://cpicpgx.org/diplotype","code":"<gene> <diplotype>","display":"<gene> <diplotype>"}]`, `text: "<diplotype>"`.
  - For custom escape diplotypes or custom escaped genes: `text: "<diplotype>"` only (no `coding`).
- `component[]`: single gene-studied component with `code`: LOINC `48018-6` (*Gene studied [ID]*) and `valueCodeableConcept`:
  - For built-in genes: `coding: [{"system":"http://www.genenames.org/geneId","code":"<hgnc_id>","display":"<hgnc_symbol>"}]`, `text: "<gene>"`.
  - For custom escaped genes: the caller-supplied `CodeableConcept` verbatim (`coding[]` and/or `text`, zero synthetic URIs).

### 2.4 Predicted Phenotype `Observation` (`id: "pheno-<slug>"`)

- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Synthesized by deterministic WASM codec from CPIC guideline snapshot"}]`
- `status`: `"final"`, `category`: `[laboratory, GE]`
- `code`: LOINC `53040-2` (*Genetic variant interpretation*)
- `subject`: `{"reference":"resource:0"}`, `effectiveDateTime`: `"<testDate>"`, optional `performer`: `[{"reference":"resource:1"}]`
- `valueCodeableConcept`: LOINC Answer coding (`http://loinc.org`) + `text` display for the derived CPIC phenotype (custom escape diplotypes and custom escaped genes map to `LA11884-6` / `"Indeterminate"` with zero derived CPIC alerts).
- `interpretation`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation","code":"<N|A|H|NEG|POS|IND>","display":"<display>"}]}]`
- `derivedFrom`: `[{"reference":"resource:<genoRef>"}]`
- `component[]`: same LOINC `48018-6` / HGNC gene-studied component as the genotype Observation.

### 2.5 Expanded CPIC `DetectedIssue` Alerts (`id: "alert-<1..A>"`)

Emitted in canonical gene order and rule order for actionable non-normal phenotypes (zero alerts for normal or escape/`Indeterminate` phenotypes):

- `meta.tag`: same `codec-derived` provenance tag as phenotype Observations.
- `status`: `"final"`
- `code`: `{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ActCode","code":"DRG","display":"Drug-Gene Interaction"}],"text":"CPIC Drug-Gene Alert: <drug> / <gene>"}`
- `severity`: `"high"`, `"moderate"`, or `"low"`
- `patient`: `{"reference":"resource:0"}`
- `identifiedDateTime`: `"<testDate>"`
- `implicated`: `[{"display":"<drug> (RxNorm:<rxnorm>)"}]`
- `evidence[]`: single element containing:
  - `code[0]`: HGNC coding (`http://www.genenames.org/geneId`) with `text: "<gene> <diplotype> (<phenotype>)"`
  - `code[1]`: RxNorm coding (`http://www.nlm.nih.gov/research/umls/rxnorm`) with `text: "<drug>"`
  - `detail`: `[{"reference":"resource:<genoRef>"},{"reference":"resource:<phenoRef>"}]`
- `detail`: `"<gene> <diplotype> (<phenotype>): <implication> Recommendation: <recommendation> [CPIC guideline snapshot 2026-03 (immutable codec table)]"`
- `reference`: `"https://cpicpgx.org/guidelines/<guideline_url>"`
- `mitigation`: `[{"action":{"text":"<recommendation>"}}]`

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| LOINC | `http://loinc.org` | Report `51969-4`, genotype `84413-4`, phenotype `53040-2`, gene component `48018-6`, phenotype `LA*` Answer codes |
| HGNC | `http://www.genenames.org/geneId` | Gene identifiers (`HGNC:*`) |
| RxNorm | `http://www.nlm.nih.gov/research/umls/rxnorm` | Implicated medication codes in `DetectedIssue.evidence` |
| CPIC Diplotypes | `https://cpicpgx.org/diplotype` | Built-in diplotype codings |
| HL7 v2-0074 | `http://terminology.hl7.org/CodeSystem/v2-0074` | Category `GE` (Genetics) |
| HL7 Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | Category `laboratory` |
| HL7 Observation Interpretation | `http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation` | `N`, `A`, `H`, `NEG`, `POS`, `IND` |
| HL7 ActCode | `http://terminology.hl7.org/CodeSystem/v3-ActCode` | `DRG` (Drug-Gene Interaction) |
| Codec Provenance | `https://lab.smarthealth.cards/CodeSystem/codec-provenance` | `codec-derived` tag on synthesized phenotypes and alerts |

## 4. Derived-Artifact Provenance

All predicted phenotype `Observation` resources and all expanded CPIC `DetectedIssue` alerts carry `meta.tag` with `system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and `code: "codec-derived"`, and every `DetectedIssue.detail` appends `[CPIC guideline snapshot 2026-03 (immutable codec table)]` so readers clearly distinguish codec-synthesized clinical guidance from the source diplotypes encoded in the card.
