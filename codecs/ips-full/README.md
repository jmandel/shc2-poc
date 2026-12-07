# `ips-full`

> Standing: Explanation · Codec overview

`ips-full` is a canonical, hash-addressed (`0x00 || sha256(wasm)`) WebAssembly codec for the complete **HL7 FHIR R4 International Patient Summary (`hl7.fhir.uv.ips#2.0.1`)** and optional embedded SMART Health Links. It takes and emits closed FHIR R4 `Shc2IpsBundle` card contents (`{ "bundle"?: Shc2IpsBundle, "shlink"?: ShlInput }`, defined in [`model.d.ts`](model.d.ts)) directly against **29 strictly closed derivative FHIR R4 profiles** ([`profiles/`](profiles/README.md)) on top of HL7 IPS 2.0.1, embeds **732,411 active clinical concepts** across 10 healthcare terminologies inside `ips-full.wasm` using the `TPK1` block-compressed terminology pack (`crates/shc2-termpack`), and compresses free-text fields with `shc2-codec-kit::strpool` (`Deflate32k`).

## Codec Identity

<!-- gen:codec-identity:ips-full -->
| Field | Value |
|---|---|
| Name | `ips-full` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/ips-full/ips-full.wasm` |
| SHA-256 | `d2de46cd647e48206565c505498d788ca6b450683fdca8c26df32e99c391375e` |
| Module size | `7,085,425` B (`6,820,688` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `512` pages (`32` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `1.0.0`) |
| Samples | `7` |
<!-- /gen -->

## Scope & Design

- **Complete HL7 IPS 2.0.1 coverage (12 clinical sections):**
  - **Mandatory sections:** Allergies & Intolerances (`48765-2`), Medication List (`10160-0` — supporting both `MedicationStatement` and `MedicationRequest` including `intent = "order" | "plan" | "instance-order"` with `medicationCodeableConcept` inline or `medicationReference` to top-level `Medication` entries with zero `contained` resources), and Problem List (`11450-4` with `problem-list-item` category, `onsetDateTime`, `abatementDateTime`, and `recordedDate`). Empty mandatory sections carry generated narratives and `emptyReason` codes (`nilknown`, `unavailable`, `notasked`, `closed`).
  - **Optional sections:** Immunizations (`11369-6`), History of Procedures (`47519-4`), Diagnostic Results — Laboratory & Radiology (`30954-2` with `status`, `Quantity.comparator`, `referenceRange`, `component[]`, and IPS `data-absent-reason: unknown` performer handling), Vital Signs (`8716-3` supporting single-value vitals, dual-coded pulse oximetry, and multi-component Blood Pressure `85354-9`), Medical Devices (`46264-8` → top-level `Device` + `DeviceUseStatement`), Social History (`29762-2` → Tobacco Use & Alcohol Use), History of Pregnancy (`10162-6` → Pregnancy Status, EDD linked via `hasMember`, and Outcome), Advance Directives (`42348-3` → `Consent` with `policy.uri` and/or `policyRule` per `ppc-1` plus optional `provision` with `type = "permit" | "deny"`, `action[]`, and `purpose[]`), and Alerts (`104605-1` → active `Flag`). Optional free-text `.note` (`text`, up to 1,024 B) is supported across all clinical resource types (`Condition`, `AllergyIntolerance`, `MedicationStatement`, `MedicationRequest`, `Immunization`, `Procedure`, `DeviceUseStatement`, and `Observation`), and `Bundle.meta.tag` supports the HL7 `SUBSETTED` tag for narrowed QR summaries.
- **Closed FHIR R4 card contents I/O (`model.d.ts`):** `shc_encode` and `shc_decode` share the single canonical card-contents contract `{ "bundle"?: Shc2IpsBundle, "shlink"?: ShlInput }` with bit-for-bit idempotence (`shc_encode(shc_decode(wire)) === wire`). `shc_encode` validates the full closed `Shc2IpsBundle` graph directly in WebAssembly, resolving `resource:N`, `urn:uuid:...`, and `ResourceType/id` references while rejecting bare `Bundle` envelopes, unknown fields, `contained` resources, unsupported extensions/primitive extensions, unsupported sections, and `entered-in-error` statuses.
- **29 closed derivative FHIR R4 profiles (`profiles/`):** Compiled from FSH (`SUSHI`) directly on top of `hl7.fhir.uv.ips#2.0.1` (`23` resource profiles + `6` closed datatype profiles including `Shc2IpsSubsettedTag` + `11` closed ValueSets, rooted at `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`). Enforces `contained 0..0`, single-patient scope, referential integrity, exclusion of `entered-in-error` statuses, FHIR R4 `ppc-1` on `Consent`, and offline-disjoint Observation slicing.
- **Best-effort vs. strict closed-profile projection (`from-bundle.ts`):** Standard HL7 IPS 2.0.1 Bundles project best-effort into `{ "bundle": Shc2IpsBundle }` with honest `clinicalUnmapped[]` and `structuralIgnored[]` receipts. Declaring `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle` in `Bundle.meta.profile` (or passing `{ strict: true }`) enforces zero `clinicalUnmapped[]` items.
- **Card contents:** Encodes and decodes a clinical IPS document Bundle alone (`0x18` → `{ "bundle": ... }`), a clinical summary with an embedded link (`0x1C` → `{ "bundle": ..., "shlink": ... }`), or a link-only card (`0x14` → `{ "shlink": ... }`).
- **732,411-concept `TPK1` terminology pack:** Covers active concepts from SNOMED CT US Edition, LOINC, RxNorm, ICD-10-CM, WHO ATC, EDQM, UCUM Common, CVX, HCPCS, and HL7 IPS Absent/Unknown. In-pack concepts encode as compact table ordinals with zero display bytes on the wire and hydrate official display strings on decode; out-of-pack codings, custom displays, and free text escape losslessly through `strpool`.
- **Strict canonicality & deterministic folding:** Every dataset has one canonical encoding (`shc_decode` re-encodes the decoded model and rejects non-canonical bytes with `MALFORMED`). When `Bundle.identifier` is omitted or equals the deterministic RFC 4122 version-5 UUID of `SHA-256(wirePayload)`, it folds to 1 wire bit and re-hydrates deterministically on decode; when `Bundle.timestamp` is omitted or equals expanded `Composition.date`, it folds to 1 wire bit. Supplying a custom `Bundle.identifier` or distinct `Bundle.timestamp` preserves it losslessly.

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
- **Rust source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/core/src/wire.rs`](rust/core/src/wire.rs), [`rust/core/src/bundle.rs`](rust/core/src/bundle.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:ips-full -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `us-polypharmacy-ips` | 39 | 29,899 | 4,056 | > Version 40 | 463 | 498 | 60.0× | Version 16-L / Version 18-M |
| `epatient-dave` | 53 | 33,836 | 3,383 | > Version 40 | 954 | 989 | 34.2× | Version 23-L / Version 26-M |
| `mikko-virtanen-eu-ips` | 115 | 92,906 | 8,075 | > Version 40 | 1,182 | 1,217 | 76.3× | Version 25-L / Version 30-M |
| `ed-trauma-transfer` | 28 | 23,838 | 3,270 | > Version 40 | 331 | 366 | 65.1× | Version 13-L / Version 15-M |
| `oncology-traveler` | 22 | 16,335 | 2,560 | Version 38-L | 257 | 292 | 55.9× | Version 12-L / Version 14-M |
| `hybrid-ips-with-shlink` | 39 | 30,144 | 4,224 | > Version 40 | 643 | 678 | 44.5× | Version 19-L / Version 22-M |
| `shlink-only-compact` | 0 | 175 | 159 | Version 9-L | 74 | 109 | 1.6× | Version 7-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# 1. Recompile the TPK1 terminology pack from local terminology distributions
bun tools/build-termpack.ts \
  --tx-dir "$SHC2_TX_DIR" \
  --editions-dir "$SHC2_EDITIONS_DIR" \
  --support-dir "$SHC2_SUPPORT_DIR" \
  --state-dir "$SHC2_STATE_DIR"

# 2. Build ips-full.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-ips-full-target bash codecs/ips-full/rust/build.sh
rm -rf /tmp/shc2-ips-full-target

# 3. Run ABI audit, shc_info, sample round-trips, 10-terminology spot checks, and fuzz suite
bun test codecs/ips-full/ips-full.test.ts

# 4. Run SUSHI + HL7 FHIR Validator closed-profile verification (offline + strict fromBundle + WASM round-trip)
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun run profiles:check ips-full
```
