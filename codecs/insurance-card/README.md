# `insurance-card` — Digital Health Insurance & Benefit Cost-Sharing Card Codec

> Standing: Explanation · Codec overview

`insurance-card` (v3) is a hash-addressed, composable 3-Hook Pocket Card WebAssembly codec built on `shc2-fhir-engine` conforming to CODEC-ABI v0.2. It supports a **dual-mode contract** for `{ "bundle"?: Bundle, "shlink"?: ShlInput }`:

- **Closed-Profile Mode** (`Bundle.meta.profile` declares `https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle`): Enforces strict closed-profile validation aligned with **CARIN Digital Insurance Card STU1.1 (`hl7.fhir.us.insurance-card#1.1.0`)** (`C4DIC-Patient`, `C4DIC-Organization`, `C4DIC-Coverage`, plus optional closed `RelatedPerson` subscriber, `Practitioner` PCP, and SBC `InsurancePlan`), rejecting invalid statuses, `Patient.telecom`, missing/mismatched `meta.lastUpdated`, unauthorized extensions, contained resources, dangling references, or mismatched `Coverage.costToBeneficiary`/`InsurancePlan` schedules, while collapsing the 4-level `InsurancePlan` cost tree into a single columnarizable flat-tuple table.
- **Open-World Lossless Mode** (`Bundle.meta.profile` does not declare `shc2-insurance-card-bundle`): Runs 100% zero-coercion lossless FHIR encoding/decoding for real upstream CARIN C4DIC 1.1 and 2.0 SBC bundles — preserving `C4DIC-ColorPalette-extension`, logos, barcodes, extra members, and arbitrary resources bit-for-bit while still leveraging the CARIN C4DIC Tier-3 `TPK2` Domain Pack.

- **Input & output contract:** [`model.d.ts`](./model.d.ts) ([`model.schema.json`](./model.schema.json))
- **Closed FHIR R4 profiles (FSH + compiled IG):** [`profiles/`](./profiles/)
- **Wire format (normative):** [`FORMAT.md`](./FORMAT.md)
- **FHIR R4 mapping (normative):** [`MAPPING.md`](./MAPPING.md)
- **Sample records:** [`examples/`](./examples/)
- **Checked test vectors:** [`vectors/`](./vectors/)

## Codec Identity

<!-- gen:codec-identity:insurance-card -->
| Field | Value |
|---|---|
| Name | `insurance-card` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/insurance-card/insurance-card.wasm` |
| SHA-256 | `409586cdb51f5b8d2670ca13bd1772c1b6a10a8b297e79a3cf9a22b5d441446d` |
| Module size | `2,370,906` B (`1,717,246` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `1,024` pages (`64` MiB) |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`insurance_card_core`) is `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`, with zero host imports, zero SIMD, and bounded 64 MiB linear memory.

## Scope & Design Notes

- **Zero custom binary formats (v3 3-Hook Architecture):** Replaces monolithic bitpacking with a thin wrapper over `shc2-fhir-engine`:
  - **Hook 1 (`InsuranceInvariantHook`):** Exact-match FHIR-to-FHIR `strip()`/`hydrate()` for profile-fixed headers, uniform `meta.lastUpdated`, duplicate `Patient`/`Coverage`/`InsurancePlan` fields, deterministic `Coverage.costToBeneficiary` elision from `InsurancePlan`, plus **Canonical Flat-Tuple Projection** collapsing matching 4-level `plan[0].{generalCost[], specificCost[].benefit[].cost[]}` rows into ONE 1-level `cost[]` table so `shc2-fhir-engine`'s `minLen >= 8` nested columnarizer compresses all cost rows together (with 100% open-world fallback for custom benefits or unexpected extensions).
  - **Hook 2 (`InsuranceTermHook`):** ~1.7 KiB Br11 Tier-3 CARIN C4DIC `TPK2` Domain Pack (100 concepts at 1-byte ordinals `0..99`) + 23 `C4DIC-*-extension` & local CodeSystem URIs stacked ahead of Tier-1 HL7 Core + THO 7.5.0.
- **Exact decimal financial arithmetic:** Preserves exact USD decimals (`$20.50`, `$45.05`, `$0.99`) and integer coinsurance percentages with zero floating-point formatting in `InsuranceInvariantHook`.
- **Entropy & Schema Engine:** Runs `shc2-fhir-engine` `encode_best()` across FHIR R4/R5 schema streams, `Hybrid-B` templates, `minLen >= 8` nested columnarization (`0x29`), and `Brotli-11` / `LZMA1(lc=0) + SpecDict-2M`.

## Showcase Samples & Measurements

Five showcase sample records live in [`examples/`](./examples/):

- `c4dic-hybrid-shl`: CARIN Digital Insurance Card summary (`6` C4DIC FHIR entries) with an embedded SMART Health Link to the full card (logo, barcode, 4-member roster, and SBC).
- `family-ppo-full`: Full family PPO card with `RxBIN`/`RxPCN`/`RxGroup`/`RxId`, PBM (`OptumRx`), C4DIC payer contact directory, claims address, non-self subscriber `RelatedPerson`, 15 in-network and out-of-network cost-sharing rows, and an embedded SMART Health Link to the 2026 SBC.
- `hdhp-hsa-individual`: Individual HSA-eligible high-deductible health plan with deductible-then-coinsurance tiers and `$0` ACA preventive care.
- `medicare-advantage-hmo`: Medicare Advantage HMO card with assigned PCP `Practitioner`, low copays, and Part D pharmacy routing.
- `minimal-pharmacy-card`: Minimal medical and pharmacy routing card without a cost-sharing schedule (`3` C4DIC FHIR resources).

<!-- gen:sizes:insurance-card -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `c4dic-hybrid-shl` | 6 | 21,128 | 2,678 | Version 39-L | 708 | 743 | 28.4× | Version 19-L / Version 23-M |
| `family-ppo-full` | 5 | 19,784 | 2,480 | Version 37-L | 554 | 589 | 33.6× | Version 17-L / Version 20-M |
| `hdhp-hsa-individual` | 4 | 12,827 | 1,916 | Version 33-L | 326 | 361 | 35.5× | Version 13-L / Version 15-M |
| `medicare-advantage-hmo` | 5 | 12,197 | 1,946 | Version 33-L | 351 | 386 | 31.6× | Version 14-L / Version 16-M |
| `minimal-pharmacy-card` | 3 | 3,018 | 765 | Version 20-L | 122 | 157 | 19.2× | Version 9-L / Version 10-M |
<!-- /gen -->

## Build & Test

```bash
# Regenerate Tier-3 CARIN C4DIC TPK2 domain pack (optional; checked into rust/core/assets/)
bun codecs/insurance-card/rust/gen-domain-pack.ts

# Rebuild insurance-card.wasm (requires rustup stable + wasm32-unknown-unknown target)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/insurance-card/rust/build.sh

# Run Rust core unit tests
CARGO_TARGET_DIR=/tmp/shc2-cargo-target cargo test --manifest-path codecs/insurance-card/rust/Cargo.toml -p insurance_card_core

# Run full audit, round-trip, closed-profile, open-world, fuzz, and viewer tests
bun test codecs/insurance-card/

# Run HL7 FHIR Validator >= 7.0 gate
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts insurance-card
```
