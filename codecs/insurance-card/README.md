# `insurance-card` — Digital Health Insurance & Benefit Cost-Sharing Card Codec

> Standing: Explanation · Codec overview

`insurance-card` is a hash-addressed, canonical WebAssembly codec conforming to CODEC-ABI v0.2. It packs structured digital health insurance wallet cards (`InsuranceCard`) — including member & subscriber identity, payer & plan identifiers, NCPDP pharmacy routing (`RxBIN`, `RxPCN`, `RxGroup`, `RxId`, PBM), payer service contacts & claims address, a 0–16 item benefit cost-sharing summary, optional assigned PCP, and an optional embedded SMART Health Link to the full Summary of Benefits & Coverage (SBC) — into a compact QR code and decodes them deterministically into a FHIR R4 `collection` `Bundle` aligned with the CARIN Digital Insurance Card IG (`hl7.fhir.us.insurance-card` STU1.1 `C4DIC-Coverage`) plus an optional SBC `InsurancePlan`.

- **Input model:** [`model.d.ts`](./model.d.ts)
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
| SHA-256 | `594b7a612b188185cc64dbf4e879aca2b52bfd1eeb770ab4d2f5fb9d8c833308` |
| Module size | `77,560` B (`32,339` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `256` pages (`16` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `collection` |
| ABI | `0.2` (codec version `0.1.0`) |
| Samples | `4` |
<!-- /gen -->

The Rust core (`insurance_card_core`) is `#![no_std]` and `#![forbid(unsafe_code)]`, with zero floating-point instructions, zero host imports, and a link-time zero-panic guard.

## Scope & Design Notes

- **Exact integer financial & routing representation:** Copayments (`copay-cents`), whole-dollar deductibles/OOP maximums (`amount-dollars`), coinsurance percentages (`0..=100`), `$0` no-charge items, 6-digit NCPDP `RxBIN` values (`20`-bit unsigned integer), and Gregorian dates (`17`-bit day offset since `1900-01-01`) are parsed, bit-packed, and formatted in pure integer arithmetic with zero floating-point operations.
- **Shared clinical string pool & canonical deduplication:** All member, payer, plan, pharmacy, contact, and benefit note strings compress through `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`), with 1-bit `subscriberId == memberId` deduplication and canonical `(benefit, network)` cost-sharing sorting.
- **CARIN C4DIC + SBC `InsurancePlan` + optional embedded link:** Decodes to `Patient` (`resource:0`), `Organization` (`resource:1`), `Coverage` (`resource:2`), and optional `InsurancePlan` (`resource:3`) when deductible, out-of-pocket max, tiered Rx, inpatient, preventive, mental-health, or out-of-network benefits are present. When `shlink` is included, `shc_decode` returns card contents `{"bundle": <Bundle>, "shlink": <ShLink>}` linking to the full SBC or real-time eligibility endpoint.

## Showcase Samples & Measurements

Four showcase sample records live in [`examples/`](./examples/):

- `family-ppo-full`: Full family PPO card with `RxBIN`/`RxPCN`/`RxGroup`/`RxId`, payer service directory, claims address, 15 in-network and out-of-network cost-sharing rows, and an embedded SMART Health Link to the 2026 SBC.
- `hdhp-hsa-individual`: Individual HSA-eligible high-deductible health plan with deductible-then-coinsurance tiers and `$0` ACA preventive care.
- `medicare-advantage-hmo`: Medicare Advantage HMO card with assigned PCP name/phone, low copays, and Part D pharmacy routing.
- `minimal-pharmacy-card`: Minimal medical and pharmacy routing card without a cost-sharing schedule (`3` FHIR resources).

<!-- gen:sizes:insurance-card -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `family-ppo-full` | 4 | 20,484 | 2,353 | Version 36-L | 390 | 425 | 48.2× | Version 15-L / Version 17-M |
| `hdhp-hsa-individual` | 4 | 12,779 | 1,757 | Version 31-L | 233 | 268 | 47.7× | Version 11-L / Version 13-M |
| `medicare-advantage-hmo` | 4 | 11,713 | 1,712 | Version 31-L | 245 | 280 | 41.8× | Version 12-L / Version 13-M |
| `minimal-pharmacy-card` | 3 | 2,213 | 672 | Version 19-L | 77 | 112 | 19.8× | Version 7-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# Rebuild insurance-card.wasm (requires rustup stable + wasm32-unknown-unknown target)
bash codecs/insurance-card/rust/build.sh

# Run full audit, round-trip, canonicality, fuzz, and benchmark suite
bun test codecs/insurance-card/insurance-card.test.ts
```
