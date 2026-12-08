# `pgx-cpic` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `pgx-cpic` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/cpic.rs`, and shared `crates/shc2-fhir-engine/`).

`pgx-cpic` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`PgxInvariantHook` and `PgxTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `pgx-cpic` v3 payload begins with a 1-byte `flags` header:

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

## 2. Hook 1: Dual-Mode `PgxInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `PgxInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Dual-Mode Contract

- **Closed-Profile Mode** (active iff `Bundle.meta.profile` contains `https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle`):
  1. **Strict Closed-Profile Validation:** Rejects non-`collection` `Bundle.type`, duplicate JSON keys, missing `Patient` or `DiagnosticReport`, multiple `Patient`/`DiagnosticReport`/`Organization` entries, unsupported resource types, non-`final` `DiagnosticReport.status` or `Observation.status`, non-`YYYY-MM-DD` dates (`effectiveDateTime`, `birthDate`, range `1900-01-01..=2079-06-06`), missing/empty gene panels (`>= 1` genotype `Observation` required), duplicate built-in or custom genes, mismatched `DiagnosticReport.result` / `subject` / `performer` references, therapeutic implication `Observation`s not linked via `derivedFrom` to a genotype `Observation`, or invalid CPIC diplotype/phenotype pairings.
  2. **Deterministic CPIC Genomics Reporting 3.0.0 Hydration:** Strips all deterministic Genomics Reporting 3.0.0 boilerplate (`Bundle.meta`, `Bundle.type`, fixed resource `id`/`fullUrl`, `DiagnosticReport.code` = `LOINC#81247-9`, `DiagnosticReport.category` = `GE`, `DiagnosticReport.result[]`, per-genotype `Observation.meta.profile`, `LOINC#84413-4`, `LOINC#48018-6` HGNC gene component, and all derived CPIC `therapeutic-implication` `Observation`s with RxNorm drug codings, CPIC phenotype codings, and deterministic `codec-provenance` tags).
  3. **Canonical Flat-Component Projection:** Collapses all built-in and custom genotype `Observation`s into a single compact `Observation` (`code.text = "@pgx-panel"`) carrying `component[]` entries: each built-in gene emits `{ code: { text: "<gene>" }, valueCodeableConcept: { coding: [{ system: "https://cpicpgx.org/diplotype", code: "<diplotype>" }] } }` (or `{ text: "<escape-diplotype>" }` for non-built-in diplotypes), and custom genes preserve their full `LOINC#48018-6` `CodeableConcept` + diplotype text. On decode, `hydrate()` expands the flat panel back into the exact canonical HL7 FHIR R4 Genomics Reporting 3.0.0 `Bundle` with all genotype and derived therapeutic-implication `Observation`s.
- **Open-World Lossless Mode** (active whenever `Bundle.meta.profile` does not declare `shc2-pgx-cpic-bundle`):
  - Applies zero domain coercion, zero reference rewriting, zero dropped entries, and zero invariant stripping (only rejecting duplicate JSON keys).
  - Because Closed-Profile Mode removes `Bundle.meta`, any open-world bundle already carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: CPIC Pharmacogenomics Tier-3 Domain Pack (`PgxTermHook`)

`PgxTermHook` stacks two declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Tier-3 `TPK2` Pack (`rust/core/assets/pgx-cpic.tpk.br`, generated by `rust/gen-domain-pack.ts`):** 6 CodeSystems, 203 concepts (`1,862 B` Br11, `4,819 B` raw) across CPIC diplotypes (`https://cpicpgx.org/diplotype`), HGNC (`http://www.genenames.org`), LOINC (`http://loinc.org`), Genomics Reporting TBD codes (`tbd-codes-cs`), RxNorm (`http://www.nlm.nih.gov/research/umls/rxnorm`), and `v2-0074`, assigned compact uvarint ordinals.
2. **Domain Exact URI Table (8 URIs at 1-byte IDs):** `shc2-pgx-cpic-bundle`, `https://cpicpgx.org/diplotype`, `http://www.genenames.org`, `tbd-codes-cs`, `genomic-report`, `genotype`, `therapeutic-implication`, and `codec-provenance`.

## 4. Deterministic Candidate Selection & Idempotence

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

## 5. Test Vectors

Checked test vectors exercising actionable CPIC panels, escape diplotypes, summary-with-link cards, and malformed/unsupported wire rejections live in [`vectors/`](./vectors/):

- [`vectors/actionable-panel.json`](./vectors/actionable-panel.json)
- [`vectors/summary-with-link-and-escape.json`](./vectors/summary-with-link-and-escape.json)
