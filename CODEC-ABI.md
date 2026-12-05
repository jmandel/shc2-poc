# Codec interface, version 0.2

A codec turns the compact bytes carried in a dense QR code into a FHIR Bundle (and/or a SMART Health Link). It is a WebAssembly module that can compute and do nothing else. Version 0.2 is 100% backward compatible with v0.1 codecs and unsigned cards.

## What a codec is

- One WebAssembly module.
- **No imports** of any kind, and no start function. A host refuses a module that has either.
- Three required exports, plus two optional exports:

| Export | Signature | Required | Meaning |
|---|---|---|---|
| `memory` | linear memory | Yes | Has a declared maximum. |
| `shc_alloc` | `(len: i32) -> i32` | Yes | Returns a pointer to `len` writable bytes, or 0 if it cannot. |
| `shc_decode` | `(ptr: i32, len: i32) -> i32` | Yes | Decodes the input at `ptr`. Returns a pointer to a result record. |
| `shc_encode` | `(ptr: i32, len: i32) -> i32` | No | Encodes the codec's JSON model into compact bytes. |
| `shc_info` | `() -> i32` | No (v0.2) | Returns a result record (`status=0`, `out_len <= 4096`) containing codec metadata JSON. |

The result record is 12 bytes, little-endian: `status: i32`, `out_ptr: u32`, `out_len: u32`.

| Status | Name | Meaning | Output |
|---|---|---|---|
| 0 | OK | Decoded. | UTF-8 JSON: a bare FHIR Bundle (v0.1/v0.2) or a v0.2 decoded card envelope (`{ bundle?, shlink? }`). |
| 1 | MALFORMED | Not a valid encoding for this codec. | A short message for logs. |
| 2 | UNSUPPORTED | This codec's format, in a version or with a feature this module does not implement. | A short message. |
| 3 | LIMIT | Valid, but would exceed the codec's or this interface's limits. | A short message. |

Hosts act on the status, never on the message.

### Optional metadata: `shc_info()` (v0.2)

A v0.2 codec may export `shc_info() -> i32` returning a 12-byte result record with `status = 0` and `out_len <= 4096` UTF-8 JSON bytes:

```json
{
  "abi": "0.2",
  "name": "example-codec",
  "version": "1.0.0",
  "fhirVersion": "4.0.1",
  "canonical": "https://example.org/codecs/example",
  "profileHints": ["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],
  "maxMemoryPages": 256,
  "hasEncode": true
}
```

Required fields are `abi`, `name`, `version`, and `fhirVersion`; `canonical`, `profileHints`, `maxMemoryPages`, and `hasEncode` are optional. Hosts call `shc_info()` on a fresh instance and return `null` when a module does not export it.

## What a host does

1. Runs static WASM audit (`src/wasm-audit.ts`): file size, no imports, no start function, integer-only opcodes, allowed ABI exports, declared memory maximum.
2. Creates a new instance for each card. Nothing carries over from one card to the next.
3. Calls `shc_alloc(len)`, copies the input in, calls `shc_decode`.
4. Reads the record and checks that memory and output stay inside host limits.
5. On status 0, parses the UTF-8 JSON and validates either a bare FHIR `Bundle` or a v0.2 decoded card envelope (`{ bundle?, shlink? }`), returning the exact decoded `text` alongside the parsed fields so callers never need to run the WASM twice.

A host never passes more than 4,096 bytes; no QR code holds more. An encoder never produces more: a dataset that would need more is not representable in that codec.

### Host safety rails and Worker isolation (v0.2)

Unified safety rails protect hosts (including mobile browsers) against broken or hostile modules without constraining legitimate cards:

| Limit | v0.2 Value | Notes |
|---|---|---|
| Module size (`moduleBytes`) | 16 MiB | Accommodates terminology packs up to ~10 MB. |
| Input size (`inputBytes`) | 4,096 bytes | Above physical QR symbol capacity. |
| Output size (`outputBytes`) | 16 MiB | Unified host ceiling for decoded JSON. |
| Live memory (`memoryBytes`) | 64 MiB | Mobile-safe runtime linear memory ceiling (existing v0.1 modules declaring up to 16,384 max pages still pass static audit while runtime growth is capped at 64 MiB). |
| Time budget (`timeoutMs`) | 2,000 ms | Hard wall-clock timeout enforced by terminating an isolated Web Worker (`src/worker-host.ts`). |

If the module traps, exhausts its stack, or runs past the host's time limit, the host terminates execution and refuses the card (`LIMIT` on timeout, `MALFORMED` on trap).

`shc_alloc` and `shc_decode` are each called once per instance. `shc_alloc(0)` returns a valid, non-zero pointer.

## Rules for every codec

- **Total.** For every input, including random bytes, the codec returns a status. It never traps, never reads or writes outside its memory, and never loops without bound.
- **Bounded.** For every input the codec finishes, and its work, memory and output are bounded by limits that follow from its own model (so many days, so many series). The codec documents those worst cases.
- **Deterministic.** The same bytes always give the same output bytes. To make this checkable, a module contains no floating-point instructions, and uses only WebAssembly 1.0 plus mutable-globals, sign-extension, multi-value, and the memory instructions of bulk-memory (`memory.copy`, `memory.fill`, `memory.init`, `data.drop`). No tables beyond what function calls need, no reference types, no threads, no SIMD.
- **Bounded stack.** A codec's own stack lives in its linear memory and can overflow silently. Recursion depth and stack use are bounded for every input.
- **Canonical.** Each dataset has exactly one encoding: if the codec accepts a byte string, encoding its output again gives the same bytes.
- **No artificial ceilings.** This interface sets no model-specific ceilings; tools that make cards warn when a card is unusually costly to decode or too dense to scan comfortably, while hosts enforce the unified safety rails above.

## Output (`1A` Decoded Card Envelope)

- Minified UTF-8 JSON with a fixed key order, so that two implementations of a codec can be compared byte for byte.
- Status 0 output is one of two forms:
  1. **Bare FHIR R4 Bundle** (v0.1 & v0.2): `{ "resourceType": "Bundle", "type": "collection", "entry": [...] }`.
  2. **`1A` Decoded Card Envelope** (v0.2): `{ "bundle"?: Bundle, "shlink"?: ShlPayload }`, containing at least one of `bundle` (a valid FHIR Bundle) or `shlink` (a SMART Health Link payload with non-empty `url` and `key`, plus optional `exp`, `flag`, `label`, `v`).
- Entries in a Bundle have `fullUrl` values `resource:0`, `resource:1`, and so on, and refer to one another by those values.
- `resource:0` is the subject of the record, a Patient, and facts refer to it. A codec whose model has no identity, or whose user chose not to include any, emits the smallest Patient that is valid FHIR (a completely empty resource is not). A host that knows who the card belongs to may replace it.

## Shared String-Pool Compression (`strpool`)

Constrained domain codecs that carry free text (names, notes, escape-hatch labels, or `shlink.url` / `shlink.label`) share the `#![no_std]`, zero-float `shc2-codec-kit::strpool` section (`crates/shc2-codec-kit/src/strpool.rs`). A string pool sits byte-aligned before the structured bit-stream so decoders decompress it once up front and read `\0`-delimited UTF-8 strings in order:

- `0x00`: empty pool (0 strings, 0 payload bytes).
- Non-empty lead byte `(mode << 6) | low6`:
  - `mode = 0` (`0b00`): Raw UTF-8 (`\0`-terminated sequential strings).
  - `mode = 1` (`0b01`): Static Order-0 Canonical Huffman (257 symbols: `0..=255` + `EOF=256`, MSB-first).
  - `mode = 2` (`0b10`): Deterministic `#![no_std]` RFC 1951 Raw DEFLATE with the codec's preset dictionary (`PoolProfile::DeflateNoDict`, `Deflate8k`, or `Deflate32k`).
  - `mode = 3` (`0b11`): Reserved — rejected as `UNSUPPORTED`.
  - Length: `low6` when `low6 < 63` (`low6 == 0` with `mode != 0` is `MALFORMED`), or `63 + ULEB128(extra)` when `low6 == 63`.

High-entropy 32-byte `shlink.key` values are kept outside the string pool so they do not pollute compression statistics.

## The developer's side: a constrained input model

The registry accepts only constrained codecs. General-purpose compression of arbitrary Bundles is not registered: it has no input model to write against and cannot give one encoding per dataset. Data with no codec goes in a SMART Health Link.

A codec publishes three things: an input model (a JSON Schema for exactly the facts it can carry), the wire format, and the mapping from model to Bundle. Developers write against the model and never construct FHIR.

- A codec module may export `shc_encode(ptr, len) -> rec`, with the same record as `shc_decode`. Its input is the model as UTF-8 JSON; its output on status 0 is the card's codec input.
- An encoder refuses a model it cannot represent exactly, with status MALFORMED and a message naming the problem. It never drops or approximates.
- A change to the model is a new codec, with a new id.

## Naming a codec

An inner card body (`codec_ref || codec_input`) begins with a codec reference:

- a registry id, written as a canonical LEB128 unsigned integer (ids 1 to 127 take one byte, ids up to 16,383 take two); or
- the byte `0x00` followed by the 32-byte SHA-256 of the module, for a codec that is not registered.

A registry id always names the same module bytes; a changed codec gets a new id. A host that meets a hash it does not have fetches the module from wherever it is offered and checks the hash before running it.

## Layer 1 Check, Signing & `VERIFY-ABI`

Every card ends with a 2-byte check: the first 2 bytes of the SHA-256 of everything before it (`inner_card_body || check(2 B)` for unsigned Mode A cards). The host verifies this check first and refuses any card that fails it; the codec sees only its `codec_input`.

Layer 2 post-quantum authentication envelopes (prefixed by the non-colliding non-canonical LEB128 sentinel `0x80 0x00` — Mode E hash buckets and Mode D inline signatures with optional `binds_sha256` preview binding), `1A` embedded SMART Health Links delivering self-hosted `application/shc2` Mode D cards (Direct `U`-flag and Manifest `POST` modes), RFC 9964 `AKP` JWKS discovery, and the policy-pinned `VERIFY-ABI v0.1` WebAssembly verifier (`verify/ml-dsa-65.wasm`) are specified in full in [`SIGNING.md`](SIGNING.md).
