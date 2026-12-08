# `ecg-strip` v3 Wire Format

> Standing: Normative · Wire format

This document specifies the v3 binary wire format encoded by `shc_encode` and decoded by `shc_decode` for `ecg-strip` (v3.0.0 — a thin 3-Hook Pocket Card composed on `shc2-fhir-engine`; source: `rust/core/src/{lib,hook,einthoven,tpk2_local}.rs`).

## 1. Architecture Overview (3-Hook Composable Engine)

`ecg-strip` v3 replaces the monolithic v2 binary serializer with a thin `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]` 3-Hook wrapper over `shc2-fhir-engine`:

1. **Hook 1 (`EcgInvariantHook` — FHIR-to-FHIR Dual-Mode Strip/Hydrate):**
   - **Closed-profile mode** (when `Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle`):
     - Enforces strict closed-profile validation (`Shc2EcgStripBundle`, `Shc2EcgStripPatient`, `Shc2EcgStripDevice`, `Shc2EcgStripLeadObservation`, `Shc2EcgStripDerivedLeadObservation`). Rejects unknown/duplicate keys, `contained`, extensions, primitive extensions (`_*`), non-`final` statuses, missing `valueSampledData`, non-integer sampling rates outside `50..=1000 Hz`, resolution outside `1..=1000 µV/LSB`, non-canonical integer tokens, dangling references, >1 Patient, >1 Device, and unsupported resource types.
     - When `codec-derived` limb leads (`III`, `aVR`, `aVL`, `aVF`) are present alongside direct leads `I` and `II`, verifies exact ordering, `meta.profile`, `codec-derived` `meta.tag`, `derivedFrom` references, and **every single integer sample** against the exact Einthoven/Goldberger equations — **rejecting any tampered derived lead with `MALFORMED`** — then elides all 4 derived entries and re-hydrates them deterministically on decode.
     - Strips fixed closed-profile invariants (`Bundle.meta`, `Bundle.type`, `fullUrl`, sequential `id`, `status`, `category`, `subject`, `device`, `valueSampledData.origin`, `dimensions`, built-in MDC lead metadata, and duplicated per-lead `effectiveDateTime`/`period`/`factor`/`interpretation`/`note`).
   - **Open-world zero-coercion mode** (when `Bundle.meta.profile` does **not** declare `shc2-ecg-strip-bundle`):
     - Preserves `Bundle.type` (with bijective escape if absent) so decode unambiguously distinguishes open-world from closed-profile.
     - Carries arbitrary upstream 1-lead, 6-lead, and 12-lead ECG Bundles (including extra resources, `telecom`, custom extensions, and measured noisy limb leads) **100% losslessly** with zero coercion.
2. **Hook 2 (`EcgTermHook` — Tier-1 THO 7.5.0 + Local ECG `TPK2` Pack):**
   - Stacks a tiny ~35-code ECG MDC (`urn:iso:std:iso:11073:10101`), LOINC, SNOMED CT, UCUM, and provenance `TPK2` v2 pack ahead of Tier-1 `tho-7.5.0.tpk.br`, plus 3 ECG URL prefixes.
3. **Hook 3 (`EinthovenLeadHook` — 15-LOC Cross-Lead Predictor + `Act6F-Rng`):**
   - Registered as `ColumnPredictorHook` ID `16` (`deps = 2`) on `SampledData.data` series across both closed-profile and open-world multi-lead ECGs:
     - `sub_tag = 1`: `III[n] = II[n] - I[n]`
     - `sub_tag = 2`: `aVR[n] = -(I[n] + II[n]) / 2` (truncating toward zero)
     - `sub_tag = 3`: `aVL[n] = (2*I[n] - II[n]) / 2` (truncating toward zero)
     - `sub_tag = 4`: `aVF[n] = (2*II[n] - I[n]) / 2` (truncating toward zero)
   - Stores only exact integer residuals (compressed with ZigZag varints or `Act6F-Rng`) whenever a lead matches within `sum(|r|) <= 2*N`, while single leads and precordial leads (`V1..V6`) use `shc2-fhir-engine`'s built-in `damped-d2` / `ar2-lms` + `Act6F-Rng`.

## 2. Top-Level Wire Framing (`shc2-fhir-engine` v3)

Every valid `ecg-strip` v3 payload begins with a 1-byte `flags` header:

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

`shc_encode` deterministically evaluates `Raw`, `Flat + Br11 + SpecDict-2M`, and `FSHM Schema` (`Hybrid-B`, nested columnarization, `EinthovenLeadHook`, `Act6F-Rng`) across `Brotli-11 (-w 21) + SpecDict-2M` and `LZMA1(lc=0,lp=0,pb=0) + SpecDict-2M`, emitting the strictly smallest verified candidate (ties break by lower `flags` byte).

## 3. Closed-Profile Bounded Dimensions

When `Bundle.meta.profile` declares `shc2-ecg-strip-bundle`:

| Dimension | Valid Range | Status on Violation |
|---|---|---|
| Sampling rate (`1000 / period`) | Integer `50..=1000` Hz | `MALFORMED` |
| Resolution (`factor * 1000`) | Integer `1..=1000` µV/LSB | `MALFORMED` |
| Direct lead count | `1..=12` leads | `MALFORMED` |
| Samples per lead | `1..=12,000` (equal across all leads) | `MALFORMED` / `LIMIT` |
| Total direct samples | `<= 24,000` | `LIMIT` |
| Direct sample value | Exact integer `-32768..=32767` (`i16`) | `MALFORMED` |
| Derived limb sample value | Exact integer `-65535..=65535` matching Einthoven/Goldberger | `MALFORMED` |

## 4. Error Status Codes

- `0 (OK)`: Valid card contents decoded/encoded.
- `1 (MALFORMED)`: Invalid JSON, invalid `{ bundle?, shlink? }` envelope, closed-profile violation, tampered `codec-derived` limb lead, truncated/corrupted wire stream, or trailing bytes.
- `2 (UNSUPPORTED)`: Reserved entropy mode (`0x0C`) or unsupported `schema_ver == 3` (FHIR R6).
- `3 (LIMIT)`: Lead sample count `> 12,000`, total direct samples `> 24,000`, or output exceeding engine `16 MiB` limit.
