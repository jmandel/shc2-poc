# `pgx-cpic` FHIR R4 Mapping

> Standing: Normative · FHIR mapping (`hl7.fhir.uv.genomics-reporting#3.0.0`)

This document specifies the closed FHIR R4 Genomics Reporting `Bundle` and card-contents envelope accepted by `shc_encode` and emitted by `shc_decode` for `pgx-cpic` (source: `rust/core/src/bundle.rs`, `json.rs`, `cpic.rs`, and `profiles/input/fsh/*.fsh`).

## 1. Input & Output Contract

`shc_encode` accepts ONLY the closed card-contents envelope `{ "bundle": Shc2PgxCpicBundle, "shlink"?: ShlInput }` and rejects bare `Bundle`, empty `{}`, link-only `{ "shlink": ... }`, unknown keys, duplicate keys, `contained`, `implicitRules`, `language`, `text`, extensions, `modifierExtension`, primitive extensions (`_*`), non-`final` statuses, unsupported resource types, and dangling references.

`shc_decode` ALWAYS emits minified UTF-8 JSON in fixed key order with zero floating-point formatting:

- **Without `shlink`:** `{"bundle":<Bundle>}`
- **With `shlink`:** `{"bundle":<Bundle>,"shlink":{"url":...,"key":...[,"exp":...][,"flag":...][,"label":...]}}`

Every entry in `Bundle.entry[]` uses sequential `fullUrl: "resource:N"` (`N = 0, 1, ...`), every internal reference uses `"resource:N"`, and every resource declares its closed `https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-*` profile derived from **`hl7.fhir.uv.genomics-reporting#3.0.0`**. Feeding `shc_decode(wire)` back into `shc_encode` produces `wire` **bit-for-bit**.

## 2. Bundle Entries

Let `hasLab` be `1` when `Organization` is present and `0` otherwise, `reportIdx = 1 + hasLab`, `obsBase = reportIdx + 1`, and `G = G_builtin + G_custom` be the total number of tested genes (built-in genes ordered canonically by index `0..=13`, followed by custom `CodeableConcept` genes in input order `1..=G_custom`).

| Entry `fullUrl` | Resource | Closed Profile (`shc2-pgx-cpic-*`) | `id` | `codec-derived` tag? |
|---|---|---|---|---|
| `resource:0` | `Patient` | `shc2-pgx-cpic-patient` | `"0"` | No |
| `resource:1` *(optional)* | `Organization` | `shc2-pgx-cpic-organization` | `"1"` | No |
| `resource:<reportIdx>` | `DiagnosticReport` | `shc2-pgx-cpic-genomic-report` | `"pgx-report"` | No |
| `resource:<obsBase + 2*ti>` | `Observation` (Genotype) | `shc2-pgx-cpic-genotype` | `"geno-<slug>"` / `"geno-custom-<1..K>"` | No |
| `resource:<obsBase + 2*ti + 1>` | `Observation` (Phenotype) | `shc2-pgx-cpic-phenotype` | `"pheno-<slug>"` / `"pheno-custom-<1..K>"` | **Yes** (optional on input) |
| `resource:<obsBase + 2*G + a>` | `Observation` (Therapeutic Implication) | `shc2-pgx-cpic-therapeutic-implication` | `"implication-<a+1>"` | **Yes** (optional on input) |

### 2.1 `Patient` (`resource:0`) and Optional `Organization` (`resource:1`)

- `Patient` (`shc2-pgx-cpic-patient`): `id: "0"`, optional `name: [{ family?, given? }]`, optional `birthDate` (`YYYY-MM-DD`).
- `Organization` (`shc2-pgx-cpic-organization`, only when laboratory is present): `id: "1"`, `name`.

### 2.2 `DiagnosticReport` (`id: "pgx-report"`, `genomic-report` `3.0.0`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report"]`
- `status`: `"final"`
- `category`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v2-0074","code":"GE","display":"Genetics"}]}]`
- `code`: `{"coding":[{"system":"http://loinc.org","code":"51969-4","display":"Genetic analysis report"}],"text":"CPIC Pharmacogenomics Diplotype Panel"}`
- `subject`: `{"reference":"resource:0"}`
- `effectiveDateTime`: `"<testDate>"` (`YYYY-MM-DD`)
- `performer`: `[{"reference":"resource:1"}]` *(present iff `Organization` is present)*
- `result[]`: references to every `Genotype`, `Phenotype`, and `TherapeuticImplication` Observation in the Bundle (each referenced once)
- `conclusion`: `"<G> CPIC pharmacogenes analyzed; <total> actionable CPIC drug-gene therapeutic implications (<high> high, <moderate> moderate, <low> low)."` (optional on input; verified against the deterministic CPIC summary when present)

### 2.3 Primary Genotype `Observation` (`id: "geno-<slug>"`, `genotype` `3.0.0`)

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype"]` (no `meta.tag`)
- `status`: `"final"`
- `category`: `[laboratory (observation-category), GE (v2-0074)]`
- `code`: LOINC `84413-4` (*Genotype display name*)
- `subject`: `{"reference":"resource:0"}`, `effectiveDateTime`: `"<testDate>"`, optional `performer`: `[{"reference":"resource:1"}]`
- `valueCodeableConcept`:
  - For built-in diplotypes on built-in genes: `coding: [{"system":"https://cpicpgx.org/diplotype","code":"<gene> <diplotype>","display":"<gene> <diplotype>"}]`, `text: "<diplotype>"`.
  - For escape diplotypes or custom genes: `text: "<diplotype>"` only (no `coding`).
- `component[]`: single `gene-studied` component (`LOINC#48018-6`, *Gene studied [ID]*):
  - For built-in genes: `coding: [{"system":"http://www.genenames.org","code":"<hgnc_id>","display":"<hgnc_symbol>"}]`, `text: "<gene>"`.
  - For custom escaped genes: caller-supplied `CodeableConcept` verbatim (`coding[]` and/or `text`, zero synthetic URIs).

### 2.4 Derived Predicted Phenotype `Observation` (`id: "pheno-<slug>"`, `finding` `3.0.0`)

Optional on `shc_encode` input; always synthesized on `shc_decode` and verified against the CPIC 2026-03 table when supplied on input:

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-phenotype"]`
- `meta.tag`: `[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Synthesized by deterministic WASM codec from CPIC guideline snapshot"}]`
- `status`: `"final"`, `category`: `[laboratory, GE]`
- `code`: LOINC `53040-2` (*Genetic variation's effect on drug metabolism*)
- `subject`, `effectiveDateTime`, optional `performer`
- `valueCodeableConcept`: verified LOINC Answer coding (`LA25391-6`, `LA10317-8`, `LA9657-3`, `LA25390-8`, `LA10315-2`, `LA25393-2`, `LA25395-7`, `LA25394-0`, `LA25392-4`, `LA19542-2`, `LA19541-4`, or `LA11884-6`) + `text` display
- `interpretation`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation","code":"<N|A|H|NEG|POS|IND>","display":"<display>"}]}]`
- `derivedFrom`: `[{"reference":"resource:<genoRef>"}]`
- `component[]`: same `LOINC#48018-6` `gene-studied` component as the primary genotype Observation.

### 2.5 Derived CPIC `TherapeuticImplication` `Observation` (`id: "implication-<1..A>"`, `therapeutic-implication` `3.0.0`)

Optional on `shc_encode` input; synthesized in canonical gene order and rule order on `shc_decode` for actionable non-normal phenotypes (zero implications for normal, escape, or custom genes), and verified against the CPIC 2026-03 table when supplied on input:

- `meta.profile`: `["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-therapeutic-implication"]`
- `meta.tag`: same `codec-derived` provenance tag as phenotype Observations
- `status`: `"final"`, `category`: `[laboratory, GE]`
- `code`: `tbd-codes-cs#therapeutic-implication` (*Therapeutic Implication*), `text: "CPIC Drug-Gene Implication: <drug> / <gene>"`
- `subject`, `effectiveDateTime`, optional `performer`
- `value[x]`: omitted (forbidden by `hl7.fhir.uv.genomics-reporting#3.0.0` `implication`)
- `interpretation`: `[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation","code":"<AA|A>","display":"<Critical abnormal|Abnormal>"}],"text":"<high|moderate|low>"}]`
- `note`:
  - `note[0]`: `{"text":"Recommendation: <recommendation> [CPIC guideline snapshot 2026-03 (immutable codec table)]"}`
  - `note[1]` *(when guideline URL is present)*: `{"text":"CPIC Guideline: https://cpicpgx.org/guidelines/<guideline_url>"}`
- `derivedFrom`: `[{"reference":"resource:<genoRef>"}]`
- `component[]` (exactly 3 official Genomics Reporting 3.0.0 slices):
  1. `therapeutic-implication` (`tbd-codes-cs#therapeutic-implication`): `valueCodeableConcept` with LOINC LA code from `genetic-therapeutic-implications-vs` and `text: "<gene> <diplotype> (<phenotype>): <implication>"`
  2. `medication-assessed` (`LOINC#51963-7`, *Medication assessed [ID]*): `valueCodeableConcept` with verified RxNorm ingredient CUI (`http://www.nlm.nih.gov/research/umls/rxnorm`) and generic drug name
  3. `conclusion-string` (`tbd-codes-cs#conclusion-string`, *Conclusion Text*): `valueString: "<recommendation>"`

## 3. Terminology Bindings

| System | URI | Usage |
|---|---|---|
| LOINC | `http://loinc.org` | Report `51969-4`, genotype `84413-4`, phenotype `53040-2`, gene component `48018-6`, medication assessed `51963-7`, phenotype/implication `LA*` Answer codes |
| Genomics Reporting TBD CS | `http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs` | `therapeutic-implication`, `conclusion-string` |
| HGNC | `http://www.genenames.org` | Gene identifiers (`HGNC:*`) matching `hl7.fhir.uv.genomics-reporting#3.0.0` `ValueSet/hgnc-vs` |
| RxNorm | `http://www.nlm.nih.gov/research/umls/rxnorm` | Assessed medication ingredient CUIs |
| CPIC Diplotypes | `https://cpicpgx.org/diplotype` | Built-in diplotype codings |
| HL7 v2-0074 | `http://terminology.hl7.org/CodeSystem/v2-0074` | Category `GE` (Genetics) |
| HL7 Observation Category | `http://terminology.hl7.org/CodeSystem/observation-category` | Category `laboratory` |
| HL7 Observation Interpretation | `http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation` | `N`, `A`, `AA`, `H`, `NEG`, `POS`, `IND` |
| Codec Provenance | `https://lab.smarthealth.cards/CodeSystem/codec-provenance` | `codec-derived` tag on synthesized phenotypes and therapeutic implications |

## 4. Derived-Artifact Provenance & Anti-Tamper Verification

All predicted phenotype `Observation` resources and all expanded CPIC `therapeutic-implication` `Observation` resources carry `meta.tag` with `system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and `code: "codec-derived"`, and every `therapeutic-implication` carries `[CPIC guideline snapshot 2026-03 (immutable codec table)]` in `note[0].text`. On `shc_encode`, any supplied `codec-derived` Observation or `DiagnosticReport.conclusion` that conflicts with the deterministic CPIC 2026-03 expansion of the primary genotypes is rejected with `MALFORMED`.
