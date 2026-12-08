# `cgm-agp` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary wire format encoded by `shc_encode` and decoded by `shc_decode` for `cgm-agp` (v3.0.0 — a thin 3-Hook Pocket Card composed on `shc2-fhir-engine`; source: `rust/core/src/{lib,hook,stats,tpk2_local}.rs`).

## 1. Architecture Overview (3-Hook Composable Engine)

`cgm-agp` v3 replaces the monolithic v2 binary serializer with a thin `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]` 3-Hook wrapper on top of `shc2-fhir-engine`:

1. **Hook 1 (`CgmInvariantHook` — FHIR-to-FHIR Dual-Mode Strip/Hydrate):**
   - **Closed-profile mode** (when `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle`):
     - Enforces strict closed-profile validation (`Shc2CgmAgpBundle`, `Shc2CgmAgpPatient`, `Shc2CgmAgpDevice`, `Shc2CgmAgpSensorReading`, and all 7 ATTD AGP summary profiles). Rejects unknown/duplicate keys, `contained`, extensions, primitive extensions (`_*`), non-`final` statuses, `comparator`, non-`mg/dL` units, dangling references, >1 Patient, >1 Device, unsupported resource types, and >16,384 readings (`LIMIT`).
     - When raw readings (`LOINC#99504-3`) are present alongside the 7 `codec-derived` ATTD AGP summary Observations, deterministically recomputes all 10 metrics in pure integer arithmetic (`stats.rs`) and **rejects any tampered summary with `MALFORMED`**.
     - Strips fixed closed-profile invariants (`Bundle.meta`, `Bundle.type`, `fullUrl`, sequential `id`, `status`, `category`, `code`, `subject`, `device`, UCUM `mg/dL` scaffolding, and the 7 verified `codec-derived` AGP summaries).
     - In 0-reading summary-only mode (7 non-derived ATTD summaries, rejecting `codec-derived` tags), compacts the 7 summaries into a single lean carrier `Observation` (`effectivePeriod` + 10 integer metric tokens in `valueSampledData.data`) and re-hydrates all 7 Observations deterministically on decode.
   - **Open-world zero-coercion mode** (when `Bundle.meta.profile` does **not** declare `shc2-cgm-agp-bundle`):
     - Preserves `Bundle.type` (with bijective escape if absent) so decode unambiguously distinguishes open-world from closed-profile.
     - Strips **only** exact default `LOINC#99504-3` `Observation.code` matches (bijectively), while every capillary fingerstick (`LOINC#41653-7`), blood glucose (`LOINC#2339-0`), molar reading (`LOINC#105272-9`), extension, narrative, and extra clinical resource round-trips 100% losslessly with zero coercion, relabeling, or summary synthesis.
2. **Hook 2 (`CgmTermHook` — Tier-1 THO 7.5.0 + Local CGM `TPK2` Pack):**
   - Stacks a tiny ~25-code CGM LOINC/UCUM/provenance `TPK2` v2 pack ahead of Tier-1 `tho-7.5.0.tpk.br`, plus 3 CGM URL prefixes (`shc2-cgm-agp-`, `hl7.org/fhir/uv/cgm`, `lab.smarthealth.cards/CodeSystem/`).
3. **Hook 3 (Generic Signal Predictors + `Act6F-Rng`):**
   - Uses `shc2-fhir-engine`'s built-in `damped-d2` / `ar2-lms` + `stride-RLE` / `step-anchor` + `Act6F-Rng` activity-context range coder on columnar glucose values and timestamps.

## 2. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `cgm-agp` v3 payload begins with a 1-byte `flags` header:

```text
Standard card:
[flags: 1 byte][optional bit-packed shlink][entropy payload (or uvar(main_len) || main_bytes || sSignal)]

SHLink-only card (flags == 0x80, 0 trailing bundle bytes):
[0x80][bit-packed shlink]
```

### Byte 0 (`flags`) Bit Layout

| Bits | Mask | Field | Semantics |
|---|---|---|---|
| `1..0` | `0x03` | `schema_ver` | `0 = Schemaless JSON`, `1 = FHIR R4 (FSHM)`, `2 = FHIR R5 (FSHM)`, `3 = R6 (UNSUPPORTED)` |
| `3..2` | `0x0C` | `entropy_mode` | `0 = Raw`, `1 = Brotli-11 + SpecDict-2M`, `2 = LZMA1(lc=0,lp=0,pb=0) + SpecDict-2M`, `3 = Reserved (UNSUPPORTED)` |
| `4` | `0x10` | `has_templates` | `1` when Hybrid-B top-level `Bundle.entry[]` columnar templates are present (requires `schema_ver >= 1`) |
| `5` | `0x20` | `has_nested_col` | `1` when nested `0..*` backbone columnarization (`minLen >= 8`) is active (requires `schema_ver >= 1`) |
| `6` | `0x40` | `has_act6f` | `1` when a trailing `Act6F-Rng` `sSignal` stream follows `uvar(main_len) || main_bytes` outside the entropy block (requires `schema_ver >= 1`) |
| `7` | `0x80` | `has_shlink` | `1` when a bit-packed SMART Health Link (`shc2-codec-kit::shlink`, zero-padded to byte boundary) precedes the bundle payload |

### Deterministic Candidate Selection (`encode_best`)

`shc_encode` deterministically evaluates `Raw`, `Flat + Br11 + SpecDict-2M`, and `FSHM Schema` (`Hybrid-B`, nested columnarization, `Act6F-Rng`) across `Brotli-11 (-w 21) + SpecDict-2M` and `LZMA1(lc=0,lp=0,pb=0) + SpecDict-2M`, emitting the strictly smallest verified candidate (ties break by lower `flags` byte).

## 3. Closed-Profile Bounded Dimensions & Pure-Integer ATTD AGP Math

When `Bundle.meta.profile` declares `shc2-cgm-agp-bundle`:

| Dimension | Valid Range | Status on Violation |
|---|---|---|
| Raw `99504-3` readings | `1..=16,384` (or `0` with complete 7-metric non-derived summary) | `MALFORMED` / `LIMIT` (`> 16,384`) |
| Glucose value (`mg/dL`) | Exact integer `20..=600` | `MALFORMED` |
| Shared UTC offset | `-12:00..=+14:00` (`Z` normalized to `+00:00`; `-00:00` and naive rejected) | `MALFORMED` |
| Reading timestamps | Strictly increasing `YYYY-MM-DDTHH:MM:SS(Z\|±HH:MM)` (`1970..=2099`) | `MALFORMED` |
| `Patient.birthDate` | Real calendar `YYYY-MM-DD` (`1800..=2099`) | `MALFORMED` |

All 7 `codec-derived` ATTD AGP summary metrics use pure-integer arithmetic (zero floating-point instructions):
- Mean glucose (tenths of `mg/dL`): `round(sum * 10 / n)`
- 5-band TIR percentages (`<54`, `54..69`, `70..180`, `181..250`, `>250` mg/dL, tenths of `%`): `round(count * 1000 / n)`
- Bergenstal GMI (tenths of `%`): `round((331_000 * n + 2_392 * sum) / (10_000 * n))`
- CV (tenths of `%`): `floor((isqrt(4_000_000 * (n * sum_sq - sum^2)) + sum) / (2 * sum))`
- Days of wear: distinct local calendar days across readings
- Sensor active percentage (tenths of `%`): `min(1000, round(n * 1000 / (round(span / nominal_step) + 1)))`

## 4. Error Status Codes

- `0 (OK)`: Valid card contents decoded/encoded.
- `1 (MALFORMED)`: Invalid JSON, invalid `{ bundle?, shlink? }` envelope, closed-profile violation, tampered `codec-derived` AGP summary, truncated/corrupted wire stream, or trailing bytes.
- `2 (UNSUPPORTED)`: Reserved entropy mode (`0x0C`) or unsupported `schema_ver == 3` (FHIR R6).
- `3 (LIMIT)`: Closed-profile reading count `> 16,384` or output exceeding engine `16 MiB` limit.
