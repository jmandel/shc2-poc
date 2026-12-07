# `insurance-card` — Digital Health Insurance & Benefit Cost-Sharing Card Codec

> Standing: Explanation · Codec overview

`insurance-card` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2 with direct closed FHIR R4 input and output (`{ "bundle": Shc2InsuranceCardBundle, "shlink"?: ShlInput }`). It packs digital health insurance wallet cards — derived directly from **CARIN Digital Insurance Card STU1.1 (`hl7.fhir.us.insurance-card#1.1.0`)** (`C4DIC-Patient`, `C4DIC-Organization`, `C4DIC-Coverage`, plus optional closed `RelatedPerson` subscriber, `Practitioner` PCP, SBC `InsurancePlan`, and embedded SMART Health Link) — into an ultra-compact QR payload with zero custom extensions and bit-for-bit idempotent round-trips (`shc_encode(shc_decode(wire)) === wire`).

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
| SHA-256 | `c8c248189a5c9e21246fdcac86d895e15f3af638f127bd7ba5c9fe737af78401` |
| Module size | `140,429` B (`52,248` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `5` |
<!-- /gen -->

The Rust core (`insurance_card_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Official CARIN C4DIC STU1.1 alignment (zero custom extensions):** Uses official C4DIC `Organization.contact[]` purposes (`PATINF`, `PAYOR`, `provider`, `pharma`, `virtual`), `Coverage.identifier:memberid` (`v2-0203#MB` + `system` + `assigner`), `Coverage.class[]` slices (`group`, `plan`, `rxbin` with PBM `name`, `rxpcn`, `rxgroup`, `rxid`), `C4DIC-AdditionalCardInformation-extension`, `C4DIC-BeneficiaryCostString-extension`, `C4DICExtendedCopayTypeCS` / DaVinci drug tiers, standard R4 `RelatedPerson` (`Coverage.subscriber`), and standard R4 `Practitioner` (`Patient.generalPractitioner`).
- **Exact decimal financial & routing arithmetic:** Exact USD decimals (whole dollars plus optional 2-digit cents, zero floats), integer coinsurance percentages (`0..=100`), 6-digit NCPDP `RxBIN` values (`20`-bit unsigned integer), and Gregorian dates (`17`-bit day offset since `1900-01-01`) are parsed, bit-packed, and formatted in pure integer arithmetic.
- **Shared clinical string pool & canonical deduplication:** All member, payer, plan, pharmacy, contact, and benefit strings compress through `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`), with 1-bit `subscriberId == memberId` deduplication, 0-byte default `meta.lastUpdated` and `memberId` system URI, and canonical `(benefit, network)` cost-sharing sorting.

## Showcase Samples & Measurements

Four showcase sample records live in [`examples/`](./examples/):

- `family-ppo-full`: Full family PPO card with `RxBIN`/`RxPCN`/`RxGroup`/`RxId`, PBM (`OptumRx`), C4DIC payer contact directory, claims address, non-self subscriber `RelatedPerson`, 15 in-network and out-of-network cost-sharing rows, and an embedded SMART Health Link to the 2026 SBC.
- `hdhp-hsa-individual`: Individual HSA-eligible high-deductible health plan with deductible-then-coinsurance tiers and `$0` ACA preventive care.
- `medicare-advantage-hmo`: Medicare Advantage HMO card with assigned PCP `Practitioner`, low copays, and Part D pharmacy routing.
- `minimal-pharmacy-card`: Minimal medical and pharmacy routing card without a cost-sharing schedule (`3` C4DIC FHIR resources).

<!-- gen:sizes:insurance-card -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `c4dic-hybrid-shl` | 6 | 21,383 | 2,807 | Version 40-L | 519 | 554 | 38.6× | Version 17-L / Version 19-M |
| `family-ppo-full` | 5 | 19,999 | 2,603 | Version 38-L | 387 | 422 | 47.4× | Version 15-L / Version 17-M |
| `hdhp-hsa-individual` | 4 | 12,838 | 1,908 | Version 33-L | 235 | 270 | 47.5× | Version 11-L / Version 13-M |
| `medicare-advantage-hmo` | 5 | 12,208 | 1,934 | Version 33-L | 244 | 279 | 43.8× | Version 11-L / Version 13-M |
| `minimal-pharmacy-card` | 3 | 3,029 | 757 | Version 20-L | 78 | 113 | 26.8× | Version 7-L / Version 9-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild insurance-card.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/insurance-card/rust/build.sh

# Run full audit, round-trip, canonicality, closed-profile, fuzz, and viewer tests
bun test codecs/insurance-card/

# Run SUSHI + HL7 FHIR Validator conformance check (offline & online tx.fhir.org)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts insurance-card --compile --tx online
```
