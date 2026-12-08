# `oncology-mcode` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `oncology-mcode` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/tables.rs`, and shared `crates/shc2-fhir-engine/`).

`oncology-mcode` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`OncologyInvariantHook` and `OncologyTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `oncology-mcode` v3 payload begins with a 1-byte `flags` header:

```text
[flags: 1 byte][optional shlink bitstream (byte-aligned)][bundle payload]
```

| Bits | Mask | Field | Meaning |
|---|---|---|---|
| `1..0` | `0x03` | `schema_ver` | `0` = Schemaless UTF-8 JSON, `1` = FHIR R4 (`FSHM` v1), `2` = FHIR R5 (`FSHM` v1 delta), `3` = FHIR R6 (`UNSUPPORTED`). |
| `3..2` | `0x0C` | `entropy_mode` | `0` = Raw uncompressed, `1` = `Brotli-11 (-w 21) + SpecDict-2M`, `2` = `LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M`, `3` = Reserved (`UNSUPPORTED`). |
| `4` | `0x10` | `has_templates` | `1` iff `Hybrid-B` top-level `Bundle.entry[]` templates are enabled (requires `schema_ver >= 1`). |
| `5` | `0x20` | `has_nested_col` | `1` iff `minLen >= 8` nested `0..*` `BackboneElement` columnarization is enabled (requires `schema_ver >= 1`). |
| `6` | `0x40` | `has_act6f` | `1` iff a trailing `Act6F-Rng` signal stream follows `[uvar main_len][main_bytes]` outside entropy compression (requires `schema_ver >= 1`). |
| `7` | `0x80` | `has_shlink` | `1` iff a byte-aligned `shc2-codec-kit::shlink` bitstream precedes the bundle payload. `flags == 0x80` with `0` trailing bytes encodes an SHLink-only card (`{"shlink":...}`). |

Malformed headers (`len == 0`, `schema_ver == 0` with `has_templates`/`has_nested_col`/`has_act6f` set, truncated streams, or trailing garbage) return `MALFORMED` (`1`). Reserved entropy (`0x0C`) or unsupported schema version (`schema_ver == 3`) return `UNSUPPORTED` (`2`).

## 2. Hook 1: Dual-Mode `OncologyInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `OncologyInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Dual-Mode Contract

- **Closed-Profile Mode** (active iff `Bundle.meta.profile` contains `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle`):
  1. **Strict Closed-Profile Validation:** Rejects non-`collection` `Bundle.type`, duplicate JSON keys, missing or multiple `Patient` / `PrimaryCancerCondition` / `Practitioner` / `Organization` / `TNMStageGroup` / `CancerDiseaseStatus` / `ECOG` / `Karnofsky` entries, unsupported resource types, missing required `Patient` identifier/name/birthDate/gender, missing `PrimaryCancerCondition` `clinicalStatus` or `onsetDateTime`, invalid calendar dates (`YYYY`, `YYYY-MM`, `YYYY-MM-DD` in `1900..=2155`), `MedicationStatement.status == "entered-in-error"`, out-of-range ECOG (`0..=4`) or Karnofsky (`10..=100` in multiples of `10`), invalid radiation dose (`1..=50000` cGy) or fractions (`1..=100`), duplicate metastatic sites, invalid internal references, and cardinality overflows (`> 8` metastatic sites, `> 24` biomarkers/variants, `> 12` systemic regimens, `> 6` radiation courses, `> 6` surgeries).
  2. **Deterministic mCODE 4.0.0 Invariant Stripping & Hydration:** Strips all deterministic mCODE 4.0.0 boilerplate (`Bundle.meta`, `Bundle.type`, sequential resource `id`/`fullUrl` `resource:0..N-1`, fixed `meta.profile` URLs, `Condition.verificationStatus` = `confirmed`, `Condition.category`, `Observation.status` = `final`, `Observation.category`, `subject` / `focus` / `reasonReference` links to `Patient` and `PrimaryCancerCondition`, standard `hasMember` TNM references, built-in `mcode-laterality-qualifier` and `mcode-histology-morphology-behavior` extensions, ECOG/Karnofsky `LOINC#89247-1` / `LOINC#89243-0` boilerplate, `mcode-genomic-variant` `LOINC#69548-6` + HGNC `LOINC#48018-6` components, `mcode-radiotherapy-course-summary` dose/session/modality extensions, and `mcode-cancer-related-surgical-procedure` boilerplate) and reconstructs the exact canonical HL7 FHIR R4 mCODE 4.0.0 `Bundle` on decode.
  3. **Canonical Lean FHIR Projection:** Projects closed-profile records onto compact FHIR entries (`Patient`, optional `Practitioner`/`Organization`, `Condition` for primary/metastatic sites, `Observation` for staging/disease-status/ECOG/Karnofsky/biomarkers, `MedicationStatement` for systemic regimens, and `Procedure` for radiation courses and surgeries) whose coded fields map directly onto Tier-3 `TPK2` ordinals while preserving full arbitrary `CodeableConcept` and `valueQuantity` escapes losslessly.
- **Open-World Lossless Mode** (active whenever `Bundle.meta.profile` does not declare `shc2-oncology-mcode-bundle`):
  - Applies zero domain coercion, zero reference rewriting, zero dropped entries, and zero invariant stripping (only rejecting duplicate JSON keys).
  - Because Closed-Profile Mode removes `Bundle.meta`, any open-world bundle already carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: mCODE 4.0.0 Tier-3 Domain Pack (`OncologyTermHook`)

`OncologyTermHook` stacks two declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Tier-3 `TPK2` Pack (`rust/core/assets/oncology-mcode.tpk.br`, generated by `rust/gen-domain-pack.ts`):** 5 CodeSystems, 166 concepts (`2,353 B` Br11, `7,681 B` raw) across SNOMED CT (primary/secondary cancer sites, AJCC TNM stage groups and T/N/M qualifiers, disease status trends, ECOG/Karnofsky, radiation modalities/techniques, surgical margins, systemic intents/status reasons), LOINC (TNM staging, tumor markers, genomic variant components, performance status), HGNC (oncology biomarker genes), ICD-10-CM (common primary sites), and THO `condition-clinical`.
2. **Domain Exact URI Table (17 URIs at 1-byte IDs):** `shc2-oncology-mcode-bundle`, mCODE 4.0.0 extensions (`mcode-laterality-qualifier`, `mcode-histology-morphology-behavior`, `mcode-cancer-disease-status-evidence-type`, `mcode-procedure-intent`, `mcode-radiotherapy-sessions`, `mcode-radiotherapy-dose-delivered-to-volume`, `mcode-radiotherapy-modality-and-technique`, `mcode-radiotherapy-modality`, `mcode-radiotherapy-technique`), `condition-related`, `http://www.genenames.org`, `http://hl7.org/fhir/sid/icd-10-cm`, `http://hl7.org/fhir/sid/icd-o-3`, `http://www.ncbi.nlm.nih.gov/gtr`, `http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl`, and `codec-provenance`.

## 4. Deterministic Candidate Selection & Idempotence

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## 5. Test Vectors

Checked test vectors exercising the flagship summary-with-link NSCLC card, the minimal early prostate card, and malformed/unsupported wire rejections live in [`vectors/`](./vectors/):

- [`vectors/nsclc-egfr-with-shlink.json`](./vectors/nsclc-egfr-with-shlink.json)
- [`vectors/prostate-and-negative.json`](./vectors/prostate-and-negative.json)
