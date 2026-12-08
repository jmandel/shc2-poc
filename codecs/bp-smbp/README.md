# `bp-smbp` — Home Blood Pressure & Self-Measured Blood Pressure (SMBP) Codec

> Standing: Explanation · Codec overview

`bp-smbp` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It accepts and emits pure closed FHIR R4 `collection` `Bundle` card contents (`{ "bundle": Shc2BpSmbpBundle, "shlink"?: ShlInput }`, with `shc_encode(shc_decode(wire)) === wire` bit-for-bit). It packs 1 to 512 lossless home blood pressure readings (typically 7–90 days of twice-daily AM/PM self-measurements), validated home cuff metadata, and an optional clinician target blood pressure into a single compact QR code, decoding deterministically into a closed FHIR R4 `collection` `Bundle` (`shc2-bp-smbp-bundle`, derived from HL7 CardX Hypertension Management IG STU1 `hl7.fhir.uv.cardx-htn-mng#1.0.0`, FHIR R4 `bp`, and ISO/IEEE 11073-10101) — including pure-integer `codec-derived` summary `Observation` resources (Overall Average BP, 7-Day Recent Average BP, AM Average BP, PM Average BP, and ACC/AHA 2017 BP Category) at zero extra QR bytes.

`bp-smbp` uses the single canonical card-contents envelope for both `shc_encode` and `shc_decode`: `{"bundle": <Shc2BpSmbpBundle>}` when no link is present and `{"bundle": <Shc2BpSmbpBundle>, "shlink": <ShlInput>}` when an embedded SMART Health Link is present. Its `shc_info()` export reports ABI `0.2` and declares profile hints for `shc2-bp-smbp-bundle`, CardX `average-smbp`, and CardX `self-measured-bp`.

- **Card-contents contract & JSON Schema:** [`model.d.ts`](./model.d.ts) · [`model.schema.json`](./model.schema.json)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Closed FHIR R4 profiles:** [`profiles/`](./profiles/)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:bp-smbp -->
| Field | Value |
|---|---|
| Name | `bp-smbp` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/bp-smbp/bp-smbp.wasm` |
| SHA-256 | `d284f7371a737eba24fdaea6416d0c8be07c6eaa2fd754ed48240b06da8735c2` |
| Module size | `2,414,522` B (`1,729,172` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`bp_smbp_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, zero `table.*` opcodes, and a link-time zero-panic guard.

## Scope & Design Notes

- **Direct closed FHIR R4 input & output:** `shc_encode` strictly validates `{ "bundle": Shc2BpSmbpBundle, "shlink"?: ShlInput }` against the closed profile rules (`Patient`, optional `Device`, optional active `Goal`, `1..=512` finalized BP reading `Observation`s, optional timestamp-paired standalone heart rate `Observation`s, and optional `codec-derived` summaries verified against deterministic integer calculations), rejecting bare Bundles, contained resources, primitive extensions, dangling references, wrong units, comparators, or conflicting derived summaries.
- **Exact reading round-trip:** Preserves every chronological minute-precision local timestamp (single shared UTC offset), exact integer systolic (`50..=300` mmHg) and diastolic (`30..=200` mmHg, `< systolic`) values, optional heart rate (`30..=250` bpm), per-reading `bodySite`, posture (`LOINC#8361-8`), and cuff size (`LOINC#8358-4`) values (with open `CodeableConcept` escapes), irregular pulse indicator, and free-text symptom notes for `1..=512` readings.
- **Same-period (AM/PM) delta prediction & optimal Rice coding:** Deterministically infers mode defaults across readings for `bodySite`, posture, and cuff size, predicts each reading from the most recent reading in the same time-of-day window (AM `04:00..=11:59` vs PM/other), models diastolic correlation with systolic (`pred_dia = clamp(base_dia + (ds >> 1), 30, sys - 1)`), chooses per-record optimal Rice parameters (`k_dt`, `k_sys`, `k_dia`, `k_hr`), and packs rare per-reading overrides and notes via sparse delta-indexed lists.
- **Zero-byte SMBP summary synthesis:** Computes Overall Average BP (`LOINC#96607-7`), 7-Day Recent Average BP (when readings span >= 2 calendar days), AM Average BP (`04:00..=11:59`), PM Average BP (`12:00..=23:59`), and ACC/AHA 2017 BP Category (`Normal`, `Elevated`, `Stage 1 Hypertension`, `Stage 2 Hypertension`, `Hypertensive Crisis`) deterministically in pure integer arithmetic and tags every derived summary `Observation` with `codec-derived`.
- **Shared clinical string pool & embedded link:** Patient/device strings, reading notes, and embedded link text (`url`, custom `flag`, `label`) compress through `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`), while the 32-byte random decryption key stays outside the pool in the structured bit-stream.

## Showcase Samples & Measurements

All sample records in [`examples/`](./examples/) use fictional patient identities:

- `minimal-7d`: 7-day, 14-reading normal home BP log (`114/73` mmHg overall average, `Normal`, standard cuff).
- `controlled-30d`: 30-day, 60-reading treated hypertension log well-controlled on lisinopril 10 mg (`124/77` mmHg, below `<130/<80` target `Goal`, with orthostatic standing check and right-arm comparison).
- `stage2-90d`: 90-day, 180-reading morning-surge Stage 2 hypertension log (`147/92` mmHg overall, UDI-identified Omron monitor, irregular pulse detections, and medication titration notes).
- `pregnancy-preeclampsia-watch`: 14-day, 28-reading third-trimester escalating BP log with headache/triage notes and an embedded SMART Health Link (`shlink`) to the full prenatal chart.

<!-- gen:sizes:bp-smbp -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `stage2-90d` | 188 | 347,799 | 7,825 | > Version 40 | 818 | 853 | 407.7× | Version 21-L / Version 24-M |
| `controlled-30d` | 68 | 123,241 | 3,821 | > Version 40 | 430 | 465 | 265.0× | Version 15-L / Version 18-M |
| `pregnancy-preeclampsia-watch` | 36 | 63,679 | 3,044 | > Version 40 | 539 | 574 | 110.9× | Version 17-L / Version 19-M |
| `minimal-7d` | 21 | 35,975 | 2,044 | Version 34-L | 163 | 198 | 181.7× | Version 10-L / Version 11-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild bp-smbp.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/bp-smbp/rust/build.sh

# Run full audit, round-trip, summary math, embedded-link, canonicality, vector, and fuzz suite
bun test codecs/bp-smbp/
```
