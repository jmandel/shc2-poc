# `raw-json`

> Standing: Explanation · Codec overview

`raw-json` (registered codec id `1`) is the eternal, zero-dependency UTF-8 JSON pass-through codec for SHC2. It accepts any valid CODEC-ABI v0.2 card-contents envelope (`{ "bundle"?: ..., "shlink"?: ... }`) across any FHIR version (**R4 / R4B / R5 / R6**) and validates it in a single `O(1)`-RAM streaming pass with zero copying, zero embedded dictionaries, zero schema tables, and no hardcoded static memory ceiling.

## Codec Identity

<!-- gen:codec-identity:raw-json -->
| Field | Value |
|---|---|
| Name | `raw-json` |
| Addressing | registered (id `1`) |
| Module | `codecs/raw-json/raw-json.wasm` |
| SHA-256 | `5b326ec35617fbc6ac86026b61f6deffbcf60ea0025777da24b48ea4c7198b83` |
| Module size | `9,339` B (`3,960` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded |
| Canonical | `false` |
| FHIR version / Bundle type | `any` / `any` |
| ABI | `0.2` (codec version `1.0.0`) |
| Preserve original IDs | `true` (baseline opt-out exception) |
| Samples | `1` |
<!-- /gen -->

## Scope & Design

- **Verbatim UTF-8 JSON identity:** `shc_encode` and `shc_decode` return the exact validated UTF-8 JSON bytes unchanged.
- **Zero-WASM `O(1)` fast-path:** Readers may either execute `raw-json.wasm` or decode `id: 1` payloads directly via `decodeRawJsonFastPath` in [`src/host.ts`](../../src/host.ts) without instantiating WebAssembly.
- **`O(1)` extra RAM:** Streaming RFC 8259 validator allocates zero heap buffers and performs zero copies, allowing multi-hundred-megabyte `.shc2` / `.shc2.gz` / SMART Health Link payloads to pass straight through.
- **Zero dependencies & tiny binary (`~9.3 KiB` raw / `~4.0 KiB` brotli):** Pure-Rust `#![no_std]` `#![forbid(unsafe_code)]` core with zero external crates, zero imports, and zero SIMD.

## Sample Sizes

<!-- gen:sizes:raw-json -->
| Sample | Entries | FHIR JSON (B) | Raw DEFLATE (B) | DEFLATE QR L | Payload (B) | Card (B) | Ratio | QR (viewer) L / M |
|---|---:|---:|---:|---|---:|---:|---:|---|
| `minimal` | 1 | 470 | 212 | Version 10-L | 470 | 473 | 1.0× | Version 15-L / Version 18-M |
<!-- /gen -->

## Documentation & Files

- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
- **FHIR mapping:** [`MAPPING.md`](MAPPING.md)
- **TypeScript model & schema:** [`model.d.ts`](model.d.ts), [`model.schema.json`](model.schema.json)
- **Checked test vectors:** [`vectors/passthrough.json`](vectors/passthrough.json)
- **Sample input:** [`examples/minimal.json`](examples/minimal.json)
- **Pure-Rust source:** [`rust/core/src/lib.rs`](rust/core/src/lib.rs), [`rust/wasm/src/lib.rs`](rust/wasm/src/lib.rs)

## Build & Test

```bash
# 1. Build pure-Rust raw-json.wasm
CARGO_TARGET_DIR=/tmp/shc2-cargo-target bash codecs/raw-json/rust/build.sh

# 2. Run Rust unit tests
CARGO_TARGET_DIR=/tmp/shc2-cargo-target cargo test --manifest-path codecs/raw-json/rust/core/Cargo.toml

# 3. Run WASM audit, identity round-trips, multi-MB scale test, and error resilience tests
bun test codecs/raw-json/raw-json.test.ts
```
