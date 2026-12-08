# `growth-chart` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `growth-chart` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/tpk2_local.rs`, and shared `crates/shc2-fhir-engine/`).

`growth-chart` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`GrowthChartInvariantHook` and `GrowthChartTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `growth-chart` v3 payload begins with a 1-byte `flags` header:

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
| `7` | `0x80` | `has_shlink` | `1` iff a byte-aligned `shc2-codec-kit::shlink` bitstream precedes the bundle payload. `flags == 0x80` with `0` trailing bytes encodes a link-only card (`{"shlink":...}`). |

Malformed headers (`len == 0`, `schema_ver == 0` with `has_templates`/`has_nested_col`/`has_act6f` set, truncated streams, or trailing garbage) return `MALFORMED` (`1`). Reserved entropy (`0x0C`) or unsupported schema version (`schema_ver == 3`) return `UNSUPPORTED` (`2`). Memory ceilings are enforced by host runtime policy rather than hardcoded protocol limits.

## 2. Hook 1: Dual-Mode `GrowthChartInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `GrowthChartInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Closed-Profile Mode

Active iff `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle`:

1. **Strict Closed-Profile Validation:**
   - Enforces `Bundle.type == "collection"`, exactly 1 `Patient` (`gender`, `birthDate` in `1900-01-01..=2099-12-31`, optional `name[0]` with `1..=4` `given` strings `<= 64` B), at most 1 `Practitioner` (`name[0].text <= 80` B), at most 1 `Organization` (`name <= 80` B), optional `gestational-age` (`22..=44` wk or `154..=314` d at `birthDate`), optional `mid-parental-height` (`120.0..=210.0` cm), and `1..=128` distinct chronological visit dates (`0..=7670` days after `birthDate`; `> 128` returns `LIMIT`).
   - Enforces exact decimal precision and clinical bounds: height/recumbent length (`20.0..=230.0` cm, 0.1 cm), weight (`0.30..=250.00` kg, 0.01 kg), head circumference (`20.0..=70.0` cm, 0.1 cm), radiographic bone age (`0..=240` mo, integer), per-observation `note[0].text` (`1..=160` B, no control characters `< 0x20` or `0x7F`).
   - Requires dual coding (`LOINC#8302-2` + `LOINC#8306-3`) for recumbent length (rejecting standalone `8306-3`).
   - Verifies any included `codec-derived` BMI `Observation` (`>= 730` days) against exact pure-integer `((weight_dag * 100_000 + height_mm^2 / 2) / height_mm^2)` and exact `derivedFrom` links to that visit's height and weight Observations, rejecting tampered values, untagged BMI, wrong `derivedFrom`, or `< 730` day BMI.
   - Rejects `contained`, `text`, `implicitRules`, `language`, `modifierExtension`, `extension`, primitive extensions (`_*`), duplicate JSON keys, `entered-in-error` statuses, unsupported resource types, and dangling internal references.
2. **Canonical Flat-Tuple FHIR Projection (`strip()`):**
   - Omits `Bundle.meta` and `Bundle.type` (absence of `Bundle.type` signals Closed-Profile Mode to `hydrate()`).
   - Emits lean `Patient`, optional `Practitioner`, optional `Organization`, and a single lean `Observation` carrying:
     - `valueSampledData.data`: space-separated chronological `age_days` integers (delta/predictor + `Act6F-Rng` coded automatically by `shc2-fhir-engine`).
     - `component[]`: uniform bitmask (`u`) or per-visit bitmask series (`f`), dense `SampledData.data` integer series for `height_mm` (`h`), `weight_dag` (`w`), `hc_mm` (`c`), and `bone_age_months` (`b`), plus optional `valueInteger` scalars for gestational age (`g`) and mid-parental height (`m`).
     - `note[]`: optional sparse per-observation notes tagged by `authorString: "<visit_idx><h|w|c|b>"`.
   - Elides all closed-profile scaffolding and all deterministically re-derived BMI `Observation`s.
3. **Canonical HL7 FHIR R4 Hydration (`hydrate()`):**
   - Deterministically expands the flat-tuple representation back into the exact canonical `Shc2GrowthChartBundle` (`resource:0..N-1`, canonical IDs, exact `XX.X` cm / `X.XX` kg / `XX.X` kg/m2 decimal formatting, dual-coded recumbent length, per-observation notes, and synthesized `codec-derived` BMI Observations at age `>= 730` days).

### 2.2 Open-World Zero-Coercion Mode

Active whenever `Bundle.meta.profile` does **not** declare `shc2-growth-chart-bundle`:

- Applies zero closed-profile validation rejections, zero coercion, zero dropped entries, and zero reference rewriting — arbitrary upstream pediatric growth bundles (imperial `lb`/`in` units, extra `Condition`s, `Patient.telecom`, extensions, `urn:uuid` references) round-trip 100% losslessly.
- Because Closed-Profile Mode omits `Bundle.type`, any open-world bundle carrying `Bundle.type` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.type`, `strip()` inserts a bijective sentinel that `hydrate()` removes verbatim.

## 3. Hook 2: Pediatric Growth Terminology Pack (`GrowthChartTermHook`)

`GrowthChartTermHook` stacks three declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Pure-Rust Local `TPK2` v2 Pack (`rust/core/src/tpk2_local.rs`):** Built lazily once per WASM instance (~60 concepts across 7 CodeSystems, 1-byte uvarint ordinals) covering pediatric anthropometric `LOINC` codes (`8302-2`, `8306-3`, `29463-7`, `39156-5`, `9843-4`, `76516-4`, `18185-9`, `85151-9`, WHO/CDC percentiles, birth weight/length), `UCUM` units (`cm`, `kg`, `g`, `kg/m2`, `mo`, `wk`, `d`, `[in_i]`, `[lb_av]`, `[oz_av]`), `observation-category`, `growth-chart` (`mid-parental-height`), `codec-provenance`, `SNOMED CT`, and `administrative-gender`.
2. **Domain Exact URI Table (4 URIs at 1-byte IDs):** `growth-chart` CodeSystem, `codec-provenance`, `observation-category`, and `administrative-gender`.
3. **Domain URL Prefixes (3 prefixes):** `shc2-growth-chart-*`, US Core `pediatric-*`, and HL7 `StructureDefinition/body*`.

## 4. Deterministic Candidate Selection & Test Vectors

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

Checked test vectors live in [`vectors/`](./vectors/):

- [`vectors/minimal-curve.json`](./vectors/minimal-curve.json)
- [`vectors/summary-with-link-and-negative.json`](./vectors/summary-with-link-and-negative.json)
