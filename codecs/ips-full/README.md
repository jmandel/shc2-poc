# `ips-full`

> Standing: Explanation · Codec overview

`ips-full` v3 is a hash-addressed (`0x00 || sha256(wasm)`) **3-Hook Pocket Card** WebAssembly codec built on [`crates/shc2-fhir-engine/`](../../crates/shc2-fhir-engine/) for the complete **HL7 FHIR R4 International Patient Summary (`hl7.fhir.uv.ips#2.0.1`)** and optional embedded SMART Health Links (`{ "bundle"?: Bundle, "shlink"?: ShlInput }`).

It operates in **Dual Mode**:
- **Closed-Profile Mode** (`Bundle.meta.profile` explicitly declares `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`): strictly enforces all **29 closed derivative FHIR R4 profiles** ([`profiles/`](profiles/README.md)), canonicalizes internal references to `resource:0..N-1`, hydrates official clinical displays on omitted `Coding.display`, strips deterministic IPS invariants via Hook 1 (`IpsInvariantHook`), and supports deterministic UUID v5 `Bundle.identifier` folding.
- **Open-World Zero-Coercion Lossless Mode** (`Bundle.meta.profile` does NOT declare `shc2-ips-bundle` — e.g. upstream HL7 IPS 2.0.1 / EU EPS Bundles): encodes and decodes with **100% lossless round-trip** (`deepStrictEqual`), preserving every unmodeled field, extension, `contained` resource, original `fullUrl`/`id`, and extra resource verbatim while still leveraging Hook 2's **799,631-concept `TPK2` terminology stack**!

## Codec Identity

<!-- gen:codec-identity:ips-full -->
| Field | Value |
|---|---|
| Name | `ips-full` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/ips-full/ips-full.wasm` |
| SHA-256 | `8130e391b7e56965193e6448b9720e056e02f49ead22a50542de783ee2a49b35` |
| Module size | `7,986,887` B (`7,283,070` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `3.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `7` |
<!-- /gen -->

## Scope & Design

- **Composable 3-Hook Architecture over `shc2-fhir-engine`:**
  - **Hook 1 (`IpsInvariantHook` in `rust/core/src/hooks.rs`):** Pure JSON-value exact-match `strip()`/`hydrate()` for IPS closed-profile invariants (`meta.profile`, `Bundle.type = "document"`, `Bundle.timestamp == Composition.date`, `fullUrl = "resource:i"`, sequential `id`, `subject`/`patient = "resource:1"`, `Composition` defaults & deterministic `section` / generated XHTML elision, adjacent `medicationReference`/`device = "resource:(i+1)"`, mandatory defaults, DAR-unknown placeholders, and UCUM `Quantity` defaults) with 100% zero-coercion passthrough in Open-World Mode.
  - **Hook 2 (`IpsTerminologyHook` in `rust/core/src/packs.rs`):** Chains four `TPK2` v2 packs ahead of Tier-1 `tho-7.5.0.tpk` (**799,631 concepts** total): local 15-concept `IPS-Absent` pack + Tier-2 `pack-open-clinical.tpk.br` (CVX, UCUM, LOINC, ICD-10-CM, HCPCS, MDC) + `pack-drug-standards.tpk.br` (EDQM, WHO ATC, RxNorm) + `pack-snomed-full.tpk.br` (SNOMED CT dual `PT + HL7-FSN`) + Tier-1 HL7 Core/THO 7.5.0.
  - **Entropy & Schema Engine:** Inherits `shc2-fhir-engine`'s `FSHM` v1 FHIR R4/R5 schema encoder, `Hybrid-B` entry templates, nested backbone columnarization, `L2..L5` typed leaves, and automatic selection between `Brotli-11 (-w 21) + SpecDict-2M` and `LZMA1(lc=0, lp=0, pb=0) + SpecDict-2M`.
- **Complete HL7 IPS 2.0.1 coverage (12 clinical sections):** Allergies & Intolerances (`48765-2`), Medication List (`10160-0`), Problem List (`11450-4`), Immunizations (`11369-6`), History of Procedures (`47519-4`), Diagnostic Results — Lab & Radiology (`30954-2`), Vital Signs (`8716-3`), Medical Devices (`46264-8`), Social History (`29762-2`), History of Pregnancy (`10162-6`), Advance Directives (`42348-3`), and Alerts (`104605-1`), plus `.note` (up to 1,024 B) and `Bundle.meta.tag` `SUBSETTED`.
- **29 closed derivative FHIR R4 profiles (`profiles/`):** Compiled from FSH (`SUSHI`) directly on top of `hl7.fhir.uv.ips#2.0.1` (`23` resource profiles + `6` closed datatype profiles + `11` closed ValueSets, rooted at `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`).
- **Card contents contract:** Encodes and decodes a clinical IPS document Bundle alone (`{ "bundle": ... }`), a hybrid card (`{ "bundle": ..., "shlink": ... }`), or a link-only card (`0x80` → `{ "shlink": ... }`) with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`).

## Documentation & Files

- **Card-contents TypeScript contract & JSON Schema:** [`model.d.ts`](model.d.ts) · [`model.schema.json`](model.schema.json)
- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **Normative FHIR mapping:** [`MAPPING.md`](MAPPING.md)
- **Closed derivative FHIR profiles:** [`profiles/README.md`](profiles/README.md) · [`profiles/profiles.json`](profiles/profiles.json)
- **FHIR Bundle projector:** [`from-bundle.ts`](from-bundle.ts)
- **QR budget thinning steps:** [`budget.ts`](budget.ts)
- **Checked test vectors:** [`vectors/`](vectors/)
- **Sample records:** [`examples/`](examples/)
- **Tests:** [`ips-full.test.ts`](ips-full.test.ts)
- **Rust source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/core/src/hooks.rs`](rust/core/src/hooks.rs), [`rust/core/src/packs.rs`](rust/core/src/packs.rs), [`rust/core/src/validate.rs`](rust/core/src/validate.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:ips-full -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `us-polypharmacy-ips` | 39 | 29,899 | 4,058 | > Version 40 | 650 | 685 | 43.6× | Version 19-L / Version 22-M |
| `epatient-dave` | 53 | 33,836 | 3,382 | > Version 40 | 830 | 865 | 39.1× | Version 21-L / Version 25-M |
| `mikko-virtanen-eu-ips` | 115 | 92,906 | 8,063 | > Version 40 | 1,422 | 1,457 | 63.8× | Version 28-L / Version 32-M |
| `ed-trauma-transfer` | 28 | 23,838 | 3,273 | > Version 40 | 522 | 557 | 42.8× | Version 17-L / Version 19-M |
| `oncology-traveler` | 22 | 16,335 | 2,562 | Version 38-L | 433 | 468 | 34.9× | Version 15-L / Version 18-M |
| `hybrid-ips-with-shlink` | 39 | 30,144 | 4,224 | > Version 40 | 819 | 854 | 35.3× | Version 21-L / Version 24-M |
| `shlink-only-compact` | 0 | 211 | 184 | Version 9-L | 135 | 170 | 1.2× | Version 9-L / Version 10-M |
<!-- /gen -->

## Build & Test

```bash
# 1. Run Rust core unit tests
CARGO_TARGET_DIR=/tmp/shc2-cargo-target cargo test --manifest-path codecs/ips-full/rust/Cargo.toml

# 2. Build ips-full.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/ips-full/rust/build.sh

# 3. Run ABI audit, shc_info, sample round-trips, open-world lossless tests, 10-terminology spot checks, and fuzz suite
bun test codecs/ips-full/

# 4. Run SUSHI + HL7 FHIR Validator closed-profile verification (offline + strict fromBundle + WASM round-trip)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ips-full
```
