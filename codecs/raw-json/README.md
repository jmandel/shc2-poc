# `raw-json`

> Standing: Explanation · Codec overview

`raw-json` (registered codec id `1`) is the eternal, zero-dependency UTF-8 JSON pass-through codec for SHC2. It accepts any valid CODEC-ABI v0.2 card-contents envelope (`{ "bundle"?: ..., "shlink"?: ... }`) across any FHIR version (**R4 / R4B / R5 / R6**) and validates it in a single `O(1)`-RAM streaming pass with zero copying, zero embedded dictionaries, zero schema tables, and no hardcoded static memory ceiling.

## Codec Identity

| Field | Value |
|---|---|
| Name | `raw-json` |
| Addressing | registered (id `1`) |
| Module | `codecs/raw-json/raw-json.wasm` |
| SHA-256 | `5b326ec35617fbc6ac86026b61f6deffbcf60ea0025777da24b48ea4c7198b83` |
| Module size | `9,339` B (`3,960` B brotli) |
| Exports | `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` |
| Declared max memory | unbounded (host-policy bounded) |
| Canonical | `false` |
| FHIR version / Bundle type | `any` / `any` |
| ABI | `0.2` (codec version `1.0.0`) |
| Preserve original IDs | `true` |

## Scope & Design

- **Verbatim UTF-8 JSON identity:** `shc_encode` and `shc_decode` return the exact validated UTF-8 JSON bytes unchanged.
- **`O(1)` extra RAM:** Streaming RFC 8259 validator allocates zero heap buffers and performs zero copies, allowing multi-hundred-megabyte `.shc2` / `.shc2.gz` / SMART Health Link payloads to pass straight through.
- **Zero dependencies & tiny binary (`~9.3 KiB` raw / `~4.0 KiB` brotli):** Pure-Rust `#![no_std]` `#![forbid(unsafe_code)]` core with zero external crates, zero imports, and zero SIMD.

## Documentation & Files

- **Normative wire format:** [`FORMAT.md`](FORMAT.md)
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
