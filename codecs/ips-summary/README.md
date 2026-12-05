# `ips-summary`

> Standing: Explanation · Codec overview

`ips-summary` is a compact, canonical, hash-addressed (`0x00 || sha256(wasm)`) WebAssembly codec for the **HL7 FHIR R4 International Patient Summary (IPS)** that trades full Big-4 terminology coverage for a small standalone WASM footprint. It embeds **8,207 official concepts** from the SNOMED CT IPS Free Set, EDQM dose forms and routes, core clinical LOINC observations, and HL7 IPS Absent/Unknown codes, paired with `shc2-codec-kit::strpool` (`Deflate32k`).

## Codec Identity

<!-- gen:codec-identity:ips-summary -->
| Field | Value |
|---|---|
| Name | `ips-summary` |
| Addressing | hash-addressed (`0x00 || sha256`) |
| Module | `codecs/ips-summary/ips-summary.wasm` |
| SHA-256 | `678105fec42f4b7216820ff2adb78db776749519d08366070564dc51472eabf7` |
| Module size | `275,333` B (`148,333` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | `512` pages (`32` MiB) |
| Canonical | `true` |
| FHIR version / Bundle type | `4.0.1` / `document` |
| ABI | `0.2` (codec version `0.2.0`) |
| Samples | `4` |
<!-- /gen -->

## Scope & Design

- **7 core IPS clinical sections:**
  - **Mandatory sections:** Allergies and Intolerances (`48765-2`), Medication Summary (`10160-0`), and Problem List (`11450-4`) — automatically emitted with standard `"No known ..."` narrative and `nilknown` `emptyReason` when empty.
  - **Optional sections:** Immunizations (`11369-6`), History of Procedures (`47519-4`), Results (`30954-2`, auto-categorizing vital-sign LOINC codes into `vital-signs` vs `laboratory`), and Medical Devices (`46264-8`).
- **8,207-concept embedded terminology table:** Stores SNOMED CT and EDQM codes in 64-entry ULEB128 delta blocks, LOINC and IPS Absent/Unknown codes in sorted tables, and all 8,207 canonical display strings in 64-entry front-coded blocks compressed with 158-rule recursive Byte-Pair Encoding (BPE). Domain-specific primary subsets encode frequent concepts in 6–13 bits with zero display bytes on the wire.
- **Lossless escape hatch:** Any concept outside the embedded 8,207-concept table (e.g. RxNorm, ICD-10-CM, ATC, multi-coding concepts, custom display overrides, or text-only concepts) encodes losslessly through the string pool.
- **Strict canonicality:** Every dataset has one canonical wire representation; `shc_decode` re-encodes the decoded model and rejects any non-canonical input with `MALFORMED`.

## Documentation & Files

- **Input TypeScript model:** [`model.d.ts`](model.d.ts)
- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **Normative FHIR mapping:** [`MAPPING.md`](MAPPING.md)
- **Checked test vectors:** [`vectors/`](vectors/)
- **Sample models:** [`examples/`](examples/)
- **Host helper, model helpers & tests:** [`codec-host.ts`](codec-host.ts), [`model.ts`](model.ts), [`ips-summary.test.ts`](ips-summary.test.ts)
- **Rust source:** [`rust/core/src/wire.rs`](rust/core/src/wire.rs), [`rust/core/src/bundle.rs`](rust/core/src/bundle.rs), [`rust/core/src/vocab.rs`](rust/core/src/vocab.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Measured Sample Sizes

<!-- gen:sizes:ips-summary -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `complex-multimorbid` | 41 | 31,455 | 3,701 | > Version 40 | 255 | 290 | 108.5× | Version 12-L / Version 14-M |
| `pediatric-asthma` | 18 | 13,606 | 2,296 | Version 36-L | 135 | 170 | 80.0× | Version 9-L / Version 10-M |
| `prenatal-summary` | 18 | 14,783 | 2,346 | Version 36-L | 134 | 169 | 87.5× | Version 9-L / Version 10-M |
| `healthy-minimal` | 9 | 6,728 | 1,493 | Version 29-L | 62 | 97 | 69.4× | Version 7-L / Version 8-M |
<!-- /gen -->

## Build & Test

```bash
# 1. Regenerate embedded vocabulary tables from snapshot (or omit --gen to re-fetch from Ontoserver & tx.fhir.org)
bun codecs/ips-summary/scripts/fetch-ips-vocab.ts --gen

# 2. Build ips-summary.wasm (keeps target/ out of repo via CARGO_TARGET_DIR)
CARGO_TARGET_DIR=/tmp/shc2-ips-summary-target bash codecs/ips-summary/rust/build.sh
rm -rf /tmp/shc2-ips-summary-target

# 3. Run ABI audit, shc_info, sample round-trips, escape tests, and fuzz suite
bun test codecs/ips-summary/ips-summary.test.ts
```
