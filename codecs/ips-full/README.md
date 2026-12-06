# `ips-full`

> Standing: Explanation · Codec overview

`ips-full` is a canonical, hash-addressed (`0x00 || sha256(wasm)`) WebAssembly codec for the complete **HL7 FHIR R4 International Patient Summary (`hl7.fhir.uv.ips#2.0.1`)** and optional embedded SMART Health Links. It embeds **732,411 active clinical concepts** across 10 standard healthcare terminologies inside `ips-full.wasm` using the `TPK1` block-compressed terminology pack (`crates/shc2-termpack`) and compresses free-text fields with `shc2-codec-kit::strpool` (`Deflate32k`).

## Codec Identity

<!-- gen:codec-identity:ips-full -->
| Field | Value |
|---|---|
| Name | `ips-full` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/ips-full/ips-full.wasm` |
| SHA-256 | `20be57c54922e1c267039db2811547ff11e29104a9e1e23b54025ccdea3db1a8` |
| Module size | `7,004,901` B (`6,793,127` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `512` pages (`32` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `1.0.0`) |
| Samples | `6` |
<!-- /gen -->

## Scope & Design

- **Complete IPS 2.0.1 coverage (12 clinical sections):**
  - **Mandatory sections:** Allergies & Intolerances (`48765-2`), Medications (`10160-0`), and Problem List (`11450-4`) — automatically emitted with standard `"No known ..."` narrative and `nilknown` `emptyReason` when empty.
  - **Optional sections:** Immunizations (`11369-6`), History of Procedures (`47519-4`), Diagnostic Results — Laboratory & Radiology (`30954-2`), Vital Signs (`8716-3`), Medical Devices (`46264-8`), Social History (`29762-2`), History of Pregnancy (`10162-6`), Advance Directives (`42348-3` → `Consent`), and Alerts (`104605-1` → `Flag`).
- **Card contents:** Encodes a clinical IPS document Bundle alone, a summary with link (`{ "bundle": ..., "shlink": ... }`), or a link-only card (`{ "shlink": ... }`).
- **732,411-concept `TPK1` terminology pack:** Covers active concepts from SNOMED CT US Edition, LOINC, RxNorm, ICD-10-CM, WHO ATC, EDQM, UCUM Common, CVX, HCPCS, and HL7 IPS Absent/Unknown. In-pack concepts encode as compact table ordinals with zero display bytes on the wire and hydrate exact official display strings on decode. Out-of-pack codings, custom displays, and free text escape losslessly through the string pool.
- **Strict canonicality:** Every dataset has one canonical encoding; `shc_decode` re-encodes the decoded model and rejects any non-canonical byte stream with `MALFORMED`.

## Documentation & Files

- **Input TypeScript model:** [`model.d.ts`](model.d.ts)
- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **Normative FHIR mapping:** [`MAPPING.md`](MAPPING.md)
- **Checked test vectors:** [`vectors/`](vectors/)
- **Sample models:** [`examples/`](examples/)
- **Host helper & tests:** [`codec-host.ts`](codec-host.ts), [`ips-full.test.ts`](ips-full.test.ts)
- **Rust source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/core/src/wire.rs`](rust/core/src/wire.rs), [`rust/core/src/bundle.rs`](rust/core/src/bundle.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:ips-full -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `us-polypharmacy-ips` | 35 | 27,180 | 3,612 | > Version 40 | 381 | 416 | 65.3× | Version 15-L / Version 17-M |
| `epatient-dave` | 54 | 31,568 | 3,305 | > Version 40 | 936 | 971 | 32.5× | Version 23-L / Version 26-M |
| `ed-trauma-transfer` | 28 | 21,156 | 2,985 | > Version 40 | 300 | 335 | 63.2× | Version 13-L / Version 15-M |
| `oncology-traveler` | 19 | 15,493 | 2,419 | Version 37-L | 263 | 298 | 52.0× | Version 12-L / Version 14-M |
| `hybrid-ips-with-shlink` | 12 | 8,652 | 1,889 | Version 32-L | 211 | 246 | 35.2× | Version 11-L / Version 13-M |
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
```
