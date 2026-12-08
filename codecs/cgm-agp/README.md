# `cgm-agp` — Lossless CGM History & Deterministic AGP Summary Codec (v3)

> Standing: Explanation · Codec overview

`cgm-agp` v3 is a hash-addressed WebAssembly codec conforming to CODEC-ABI v0.2, built as a thin **3-Hook Pocket Card** on top of `shc2-fhir-engine`. It packs lossless Continuous Glucose Monitoring (CGM) reading histories into a single QR code with **dual-mode support**:

- **Closed-profile mode** (`Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle`): Enforces strict in-WASM closed FHIR R4 validation against the 17 derivative profiles of **HL7 FHIR CGM IG 1.0.0** (`hl7.fhir.uv.cgm#1.0.0`), deterministically verifies & elides the 7 `codec-derived` ATTD AGP summary `Observation`s (rejecting any tampered summary with `MALFORMED`), supports ultra-compact 0-reading ATTD summary-only cards (`<= V11-L`), and guarantees bit-for-bit idempotence `shc_encode(shc_decode(wire)) === wire`.
- **Open-world zero-coercion mode** (`Bundle.meta.profile` does **not** declare `shc2-cgm-agp-bundle`): Carries arbitrary upstream HL7 CGM or mixed-glucose FHIR Bundles **100% losslessly** — stripping only exact `LOINC#99504-3` defaults while capillary fingersticks (`LOINC#41653-7`), blood glucose (`LOINC#2339-0`), molar readings (`LOINC#105272-9`), extensions, and extra clinical resources ride alongside untouched with zero relabeling or CGM mean contamination.

- **Input model:** [`model.d.ts`](./model.d.ts) ([JSON Schema](./model.schema.json))
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Closed FHIR R4 profiles (FSH/SUSHI):** [`profiles/`](./profiles/)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:cgm-agp -->
| Field | Value |
|---|---|
| Name | `cgm-agp` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/cgm-agp/cgm-agp.wasm` |
| SHA-256 | `8394f5b4d6efcfb17a52e1157e79cd1c8a21b8c2fe6d685e7ff0d72a23da0bec` |
| Module size | `2,360,182` B (`1,713,266` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`cgm_agp_core`) is `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`, with zero host imports and zero SIMD.

## Scope & Design Notes

- **Hook 1 (`CgmInvariantHook`):** Pure FHIR-to-FHIR dual-mode strip/hydrate for closed `Shc2CgmAgpBundle` (exact validation, pure-integer ATTD AGP summary verification/elision/hydration, and summary-only mode) plus 100% open-world zero-coercion pass-through.
- **Hook 2 (`CgmTermHook`):** Tier-1 HL7 Core + THO 7.5.0 stacked behind a ~25-code CGM LOINC/UCUM/provenance local `TPK2` pack.
- **Hook 3 (Generic Engine Predictors + `Act6F-Rng`):** Uses `shc2-fhir-engine`'s built-in `damped-d2` + `stride-RLE` + `step-anchor` + `Act6F-Rng` activity-context range coder with automatic `Brotli-11` / `LZMA1(lc=0)` + `SpecDict-2M` selection — **beating monolithic v2 by `-151 B (-9.6%)` on `t1d-variable-14d` (`1,414 B`, `V28-L`)** while pulling `libre-14d` to `1,912 B` (`V33-L`).
- **Strict interstitial scope in [`from-bundle.ts`](./from-bundle.ts):** Even the closed-profile projector restricts `rawReadings` strictly to interstitial LOINCs (`99504-3`, `105272-9`, `14745-4`), logs capillary/blood/serum/plasma LOINCs (`41653-7`, `2339-0`, `2345-7`, `15074-8`) into `clinicalUnmapped`, and returns `canProject() === 0` for fingerstick-only bundles.

## Showcase Samples & Measurements

All showcase records in [`examples/`](./examples/) use fictional patient identities (source script: [`scripts/fetch-cgm.ts`](./scripts/fetch-cgm.ts)):

- `libre-14d`: 14-day FreeStyle Libre trace at minute precision.
- `libre-7d-exact`: 7-day FreeStyle Libre trace preserving exact 1-second timestamps.
- `t1d-variable-14d`: 14-day Type 1 Diabetes trace exercising all five Time-in-Range bands, sensor gaps, and high glycemic variability.
- `clinic-3d-compact`: 3-day FreeStyle Libre trace sized for a compact QR symbol.
- `clinic-3d-hybrid-shl`: 3-day FreeStyle Libre trace carrying an embedded SMART Health Link (summary-with-link card) pointing to a fuller remote record.

<!-- gen:sizes:cgm-agp -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `libre-14d` | 4,028 | 2,753,535 | 49,623 | > Version 40 | 1,912 | 1,947 | 1414.2× | Version 33-L / Version 38-M |
| `libre-7d-exact` | 2,025 | 1,384,206 | 27,286 | > Version 40 | 1,617 | 1,652 | 837.9× | Version 30-L / Version 34-M |
| `t1d-variable-14d` | 3,801 | 2,599,372 | 50,945 | > Version 40 | 1,414 | 1,449 | 1793.9× | Version 28-L / Version 32-M |
| `clinic-3d-compact` | 873 | 596,894 | 12,022 | > Version 40 | 549 | 584 | 1022.1× | Version 17-L / Version 20-M |
| `clinic-3d-hybrid-shl` | 873 | 597,099 | 12,187 | > Version 40 | 678 | 713 | 837.4× | Version 19-L / Version 22-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild cgm-agp.wasm (requires rustup stable + wasm32-unknown-unknown target)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/cgm-agp/rust/build.sh

# Run full audit, round-trip, summary math, zero-coercion, fuzz, profile, and benchmark suites
bun test codecs/cgm-agp/
```
