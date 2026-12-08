# `genetic-pedigree` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `genetic-pedigree` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/tables.rs`, `rust/core/src/tpk2_local.rs`, and shared `crates/shc2-fhir-engine/`).

`genetic-pedigree` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`PedigreeInvariantHook` and `PedigreeTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `genetic-pedigree` v3 payload begins with a 1-byte `flags` header:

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

Malformed headers (`len == 0`, `schema_ver == 0` with `has_templates`/`has_nested_col`/`has_act6f` set, truncated streams, or trailing garbage) return `MALFORMED` (`1`). Reserved entropy (`0x0C`) or unsupported schema version (`schema_ver == 3`) return `UNSUPPORTED` (`2`). Memory ceilings are enforced by host runtime policy rather than hardcoded protocol limits.

## 2. Hook 1: Dual-Mode `PedigreeInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `PedigreeInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Closed-Profile Mode

Active iff `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle`:

1. **Strict Closed-Profile Validation:**
   - Enforces `Bundle.type == "collection"`, unique `fullUrl`s, single `Patient` proband, single `Group` (`type == "person"`, `actual == true`, `name == "Family Pedigree"`, `quantity == N`, `member` referencing ONLY proband `Patient`), at most 1 `Practitioner`, at most 1 `Organization`, `0..=8` proband `Condition`s, `0..=4` proband `Observation`s, and `1..=48` total pedigree members (`> 48` returns `LIMIT`).
   - Rejects `contained`, `text`, `implicitRules`, `language`, `modifierExtension`, `meta.tag`, primitive extensions (`_*`), duplicate JSON keys, unauthorized extensions, `entered-in-error` `FamilyMemberHistory.status`, FHIR R4 `fhs-1` (`bornString` + `ageAge` simultaneously), `pedigree-age-years` without `bornString` on `FamilyMemberHistory`, `age == 0` (`age-1`), dangling internal references, unsupported resource types, duplicate `pedigree-member-id` values, and any parent-graph cycle (iterative 3-color DFS over `(mother_index, father_index)`).
2. **Canonical Flat-Tuple FHIR Projection (`strip()`):**
   - Omits `Bundle.meta` (signaling Closed-Profile Mode to `hydrate()`) and `Bundle.type`.
   - Emits an optional lean `Group` header (counselor name, clinic name, indication, ancestry notes) followed by `N` uniform flat-tuple `FamilyMemberHistory` rows (`0..N-1`) with **zero `extension[]` arrays** and **zero derived `note[]` variant strings**:
     - Member `0` carries `pedigree-recorded-date` in `date`; optional structured names use `identifier[]`; default display labels matching `RELATIONS[r].default_label` collapse to `"@"`.
     - Canonical `sex` implied by gendered `v3-RoleCode` relationships is omitted bijectively; non-default sex values ride explicitly.
     - Living/deceased age matching `recordedYear - birthYear` or `deceasedYear - birthYear` is omitted bijectively with unambiguous markers (`deceasedBoolean: false` / `deceasedString`) when age is absent.
     - Parent/twin/consanguinity/adoption graph edges ride in a compact `note[0].text` tuple (omitted for founders with no edges).
     - Conditions ride in `condition[]` with built-in SNOMED displays and UCUM `Age` boilerplate stripped; proband `clinicalStatus != "active"` rides in `condition[].outcome.text`.
     - Genetic variants (proband and relative) ride in `reasonCode[]` with HGNC gene + clinical significance as 1-byte `TPK2` codings, discrete variant string in `coding[0].version`, and `coding[0].userSelected: true` when repeating the immediately preceding familial variant string.
3. **Canonical HL7 FHIR R4 Hydration (`hydrate()`):**
   - Deterministically expands the flat-tuple representation back into the exact canonical closed-profile HL7 FHIR R4 `Bundle` (`resource:0..N-1` `fullUrl`s, canonical entry and field order, proband `Patient`/`Condition`/`Observation`, `Practitioner`, `Organization`, `Group`, `FamilyMemberHistory` with `fhs-1`-compliant age extensions, and derived `note[]` genetic finding summaries).

### 2.2 Open-World Zero-Coercion Mode

Active whenever `Bundle.meta.profile` does **not** declare `shc2-genetic-pedigree-bundle`:

- Applies zero closed-profile validation rejections, zero coercion, zero dropped entries, and zero reference rewriting — real upstream HL7 Genomics Reporting and `FamilyMemberHistory` bundles round-trip 100% losslessly.
- Because Closed-Profile Mode omits `Bundle.meta`, any open-world bundle carrying `Bundle.meta` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.meta`, `strip()` inserts a bijective `{ "versionId": "@ow" }` marker (escaping literal `@ow` values by prepending `@`), which `hydrate()` removes verbatim.

## 3. Hook 2: Genomics & Pedigree Domain Pack (`PedigreeTermHook`)

`PedigreeTermHook` stacks three declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Pure-Rust Local `TPK2` v2 Pack (`rust/core/src/tpk2_local.rs`):** Built lazily once per WASM instance from `tables.rs` across 11 CodeSystems (~115 concepts, 1-byte uvarint ordinals) covering HL7 `v3-RoleCode` relationships, `administrative-gender`, 27 SNOMED CT hereditary conditions, 31 ACMG `HGNC` genes, CG Genomics `LOINC` codes (`69548-6`, `48018-6`, `53037-8`, `81252-9`, `48004-6`, `48005-3`, `LA9633-4`, `LA9634-2`, pathogenicity codes), `pedigree-variant-status`, `condition-clinical`, `condition-ver-status`, `observation-category`, `v2-0074`, and `tbd-codes-cs`.
2. **Domain Exact URI Table (11 URIs at 1-byte IDs):** HGNC, HGVS, ClinVar, `pedigree-variant-status`, Genomics Reporting `tbd-codes-cs`, `v3-RoleCode`, `administrative-gender`, `condition-clinical`, `condition-ver-status`, `observation-category`, and `v2-0074`.
3. **Domain URL Prefixes (3 prefixes):** `shc2-genetic-pedigree-*`, `pedigree-*`, and `http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/`.

## 4. Deterministic Candidate Selection & Test Vectors

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

Checked test vectors live in [`vectors/`](./vectors/):

- [`vectors/minimal-nuclear-trio.json`](./vectors/minimal-nuclear-trio.json)
- [`vectors/hboc-shlink-and-rejections.json`](./vectors/hboc-shlink-and-rejections.json)
