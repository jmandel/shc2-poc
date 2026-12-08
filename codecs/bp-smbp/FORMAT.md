# `bp-smbp` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary payload encoded by `shc_encode` and decoded by `shc_decode` for `bp-smbp` (source: `rust/core/src/lib.rs`, `rust/core/src/hook.rs`, `rust/core/src/tpk2_local.rs`, and shared `crates/shc2-fhir-engine/`).

`bp-smbp` v3 uses **zero custom binary formats**: every payload uses the unified `shc2-fhir-engine` v3 wire framing combined with two declarative hooks (`BpSmbpInvariantHook` and `BpSmbpTermHook`).

## 1. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `bp-smbp` v3 payload begins with a 1-byte `flags` header:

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

## 2. Hook 1: Dual-Mode `BpSmbpInvariantHook` (`rust/core/src/hook.rs`)

Before schema encoding (`strip()`) and after schema decoding (`hydrate()`), `BpSmbpInvariantHook` performs a pure lossless FHIR-to-FHIR `JsonValue` transformation:

### 2.1 Closed-Profile Mode

Active iff `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle`:

1. **Strict Closed-Profile Validation:**
   - Enforces `Bundle.type == "collection"`, optional `Bundle.identifier` / `Bundle.timestamp`, exactly 1 `Patient`, at most 1 `Device` (BP cuff monitor), at most 1 `Goal` (active BP target `80..=200` / `40..=120` mmHg with `dia < sys`), and either:
     - **Readings Mode:** `1..=512` `LOINC#85354-9` BP readings (`> 512` returns `LIMIT`) with shared UTC offset (`-12:00..=+14:00`, rejecting `-00:00` and non-zero seconds), strictly unique minute timestamps, `systolic` `50..=300` mmHg, `diastolic` `30..=200` mmHg (`dia < sys`), optional `heart_rate` `30..=250` `/min` (embedded or 1:1 paired standalone `LOINC#8867-4`), optional `bodySite`, `posture` (`8361-8`), `cuffSize` (`8358-4`) (built-in or `CodeableConcept` escapes `<= 4` codings), optional `irregular-pulse`, and optional `note[0].text` (`1..=160` B, no control chars). Any included `codec-derived` `96607-7` average (`overall`, `7d`, `am`, `pm`) or `acc-aha-2017-bp-category` `Observation` is strictly verified against pure-integer half-up calculations and ACC/AHA 2017 thresholds.
     - **Summary-Only Mode:** `0` raw readings, `0` standalone HR Observations, and exactly 1 primary `LOINC#96607-7` `AverageSMBP` Observation (`NumberOfMeasurementsExt` `1..=65535`, `effectivePeriod`, `avg_sys`/`avg_dia`, optional `avg_hr`, optional verified `bp-category`).
   - Rejects `contained`, `text`, `implicitRules`, `language`, `modifierExtension`, primitive extensions (`_*`), duplicate JSON keys, unauthorized extensions, unsupported resource types, and dangling internal references.
2. **Canonical Flat-Tuple FHIR Projection (`strip()`):**
   - Omits `Bundle.meta` and `Bundle.type` (absence of `Bundle.type` signals Closed-Profile Mode to `hydrate()`).
   - Emits lean `Patient`, optional lean `Device` (stripping fixed `type` and `deviceName[0].type`), and a single lean `Observation`:
     - **Readings Mode:** `effectiveDateTime` holds the first reading timestamp + UTC offset; `valueSampledData.data` holds space-separated minute offsets (`time_min[i] - first_min`); `component[]` carries dense `SampledData.data` integer series for `systolic` (`s`), `diastolic` (`d`), `heart_rate` (`r`, plus optional sparse index list `rm`), packed mode-default header (`p`, plus optional `da`/`dp`/`dc` custom default `CodeableConcept`s), sparse overrides (`ao`/`po`/`co` and `a<idx>`/`p<idx>`/`c<idx>`), irregular-pulse indices (`i`), and optional packed target BP (`t`); sparse per-reading notes ride in `note[]` tagged by `authorString: "<idx>"`. All closed-profile scaffolding and all deterministically re-derived CardX SMBP averages and ACC/AHA 2017 category Observations are elided.
     - **Summary-Only Mode:** `effectiveDateTime` holds `start_min` + UTC offset; `valueSampledData.data` holds `"{delta_min} {num_measurements} {avg_sys} {avg_dia} {avg_hr}"`; optional `t` component holds target BP.
3. **Canonical HL7 FHIR R4 Hydration (`hydrate()`):**
   - Deterministically expands the flat-tuple representation back into the exact canonical `Shc2BpSmbpBundle` (`resource:0..N-1`, CardX `NumberOfMeasurementsExt`, pure-integer `bp-average-overall`, `bp-average-7d`, `bp-average-am`, `bp-average-pm`, `bp-category` with ACC/AHA 2017 classification and `v3-ObservationInterpretation`, and chronological `bp-0..bp-(N-1)` readings).

### 2.2 Open-World Zero-Coercion Mode

Active whenever `Bundle.meta.profile` does **not** declare `shc2-bp-smbp-bundle`:

- Applies zero closed-profile validation rejections, zero coercion, zero dropped entries, and zero reference rewriting — arbitrary upstream CardX / clinical BP bundles (sub-minute timestamps, decimal mmHg values, `MedicationStatement`s, `Patient.telecom`, custom extensions, `urn:uuid` references) round-trip 100% losslessly.
- Because Closed-Profile Mode omits `Bundle.type`, any open-world bundle carrying `Bundle.type` passes through unchanged at `0` extra bytes. If an open-world bundle omits `Bundle.type`, `strip()` inserts a bijective sentinel that `hydrate()` removes verbatim.

## 3. Hook 2: CardX HTN / SMBP Domain Pack (`BpSmbpTermHook`)

`BpSmbpTermHook` stacks three declarative tables ahead of Tier-1 HL7 R4 Core + THO 7.5.0:

1. **Pure-Rust Local `TPK2` v2 Pack (`rust/core/src/tpk2_local.rs`):** Built lazily once per WASM instance (~55 concepts across 9 CodeSystems, 1-byte uvarint ordinals) covering CardX HTN & vital-signs `LOINC` codes (`85354-9`, `55284-4`, `96607-7`, `8480-6`, `96608-5`, `8462-4`, `96609-3`, `8867-4`, `8361-8`, `8358-4`), `UCUM` (`mm[Hg]`, `/min`, `{beats}/min`), `SNOMED CT` body sites/postures/diagnoses, `observation-category`, `v3-ObservationInterpretation`, `bp-smbp`, `codec-provenance`, ISO 11073 PHD (`528391`), and `administrative-gender`.
2. **Domain Exact URI Table (7 URIs at 1-byte IDs):** `bp-smbp`, `codec-provenance`, `NumberOfMeasurementsExt`, ISO 11073 PHD, `observation-category`, `v3-ObservationInterpretation`, and `administrative-gender`.
3. **Domain URL Prefixes (2 prefixes):** `shc2-bp-smbp-*` and `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/`.

## 4. Deterministic Candidate Selection & Test Vectors

`shc_encode` evaluates `shc2-fhir-engine::encode_card_envelope` deterministically across Raw, Flat+Br11, and Schema (`R4`/`R5` × `templates` × `nested_col`) under `Brotli-11 (-w 21)` and `LZMA1(lc=0)` with `SpecDict-2M`, selecting the strictly smallest payload. For every valid encoded payload, `shc_encode(shc_decode(wire)) === wire` bit-for-bit.

Checked test vectors live in [`vectors/`](./vectors/):

- [`vectors/minimal-and-controlled.json`](./vectors/minimal-and-controlled.json)
- [`vectors/negative-and-shlink.json`](./vectors/negative-and-shlink.json)
