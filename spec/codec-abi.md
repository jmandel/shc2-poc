# Merkle v1 WASM Engine ABI (`fhir`)

Standing: Normative

This specification defines the live WebAssembly Engine ABI implemented by the unified `fhir` codec (`id: 2`, [`crates/shc2-merkle/src/lib.rs`](../crates/shc2-merkle/src/lib.rs)), its typed TypeScript host ([`src/merkle-wasm.ts`](../src/merkle-wasm.ts)), its persistent browser Web Worker host ([`src/merkle-worker.ts`](../src/merkle-worker.ts)), and the static WASM sandbox audit ([`src/wasm-audit.ts`](../src/wasm-audit.ts)). Section 9 documents the legacy `CODEC-ABI v0.2` interface as an optional historical escape hatch for hash-addressed standalone WASMs.

## 1. Binary builds, module requirements & exports

The reference engine builds two zero-import binaries from the same source.

The decoder exports the shared operations below. The encoder adds encoding and byte accounting. The [registry](registry.md) lists the current decoder measurements.

Every conformant `fhir` WebAssembly binary MUST be a single WebAssembly binary version 1 module with:

- **Zero imports** (import section absent or containing 0 entries).
- **No start section** (section id `8` MUST be absent).
- **Exactly one linear memory**, unshared, 32-bit (not `memory64`).
- **No unexpected exports** outside the exact tables below (enforced by `tools/docs-check.ts` and [`src/wasm-audit.ts`](../src/wasm-audit.ts)).

### 1.1 Decoder exports (`shc2-merkle-decode.wasm`, exact set of 11)

| Export | Kind | Signature | Meaning |
|---|---|---|---|
| `memory` | Memory (`2`) | linear memory | Single unshared 32-bit linear memory. |
| `alloc` | Function (`0`) | `(len: i32) -> i32` | Allocates `len` writable bytes (minimum capacity 1) in linear memory and returns their byte offset. |
| `dealloc` | Function (`0`) | `(ptr: i32, len: i32) -> ()` | Releases a buffer previously allocated by `alloc(len)`. |
| `shc2_result_ptr` | Function (`0`) | `() -> i32` | Byte offset of the shared result buffer populated by the most recent `shc2_*` call. |
| `shc2_result_len` | Function (`0`) | `() -> i32` | Byte length of the shared result buffer populated by the most recent `shc2_*` call. |
| `shc2_put_object` | Function (`0`) | `(ptr: i32, len: i32) -> i32` | Validates an `MKV1` envelope header, verifies/computes `SHA-256(raw_bytes)`, stores the object in the engine's in-memory `MerkleStore`, and writes the 64-byte lowercase hex SHA-256 to the result buffer (returns `64` on success). |
| `shc2_has_object` | Function (`0`) | `(hash_ptr: i32, hash_len: i32) -> i32` | Returns `1` if the 64-char hex SHA-256 object is loaded in the engine's `MerkleStore`, `0` if absent, or `< 0` on invalid hash hex. |
| `shc2_set_a0_baseline` | Function (`0`) | `(hash_ptr: i32, hash_len: i32) -> i32` | Registers the A0 universal baseline manifest SHA-256 used by `hashMode = 0` (`none0`) cards. Returns `0` on success. |
| `shc2_inspect_header` | Function (`0`) | `(card_ptr: i32, card_len: i32) -> i32` | Parses an `SH2` card header without requiring loaded packs and writes a JSON header summary (`magic`, `hashMode`, `manifestHash`, `frameFlags`, `version`, `hashModeName`, `payloadCodec`, byte lengths) to the result buffer. |
| `shc2_inspect_manifest` | Function (`0`) | `(ptr: i32, len: i32) -> i32` | Parses a raw `MKV1` manifest object (`kind = 1`) and writes a JSON object (`{ id, schema, dict, text_model, vocab, prior, table, view }`) listing all referenced child SHA-256 hashes. |
| `shc2_decode` | Function (`0`) | `(card_ptr: i32, card_len: i32) -> i32` | Decodes an `SH2` card payload using objects loaded in `MerkleStore` and writes minified UTF-8 JSON card contents to the result buffer. |

### 1.2 Encoder-only exports (`shc2-merkle-encode.wasm`, superset of 13)

`shc2-merkle-encode.wasm` exports all 11 decoder exports above plus:

| Export | Kind | Signature | Meaning |
|---|---|---|---|
| `shc2_encode` | Function (`0`) | `(json_ptr: i32, json_len: i32, manifest_ptr: i32, manifest_len: i32) -> i32` | Encodes the supplied UTF-8 JSON using 64 ASCII hex digits for a specialty Pack or a zero-length argument for Base. The result contains the SH2 payload. |
| `shc2_last_breakdown` | Function (`0`) | `() -> i32` | Writes JSON byte accounting for the most recent successful encoding. An unsuccessful encode clears the previous result. |

## 2. Result buffer & status codes

Except for the two result accessors, every `shc2_*` function returns a signed 32-bit status `rc`:

- **`rc >= 0` (success):** For `shc2_has_object`, `rc` is boolean `0` or `1`. For all other functions, `rc` is the byte length of the output placed in the engine's internal result buffer, read immediately via `shc2_result_ptr()` and `shc2_result_len()`.
- **`rc < 0` (error):** The result buffer holds a short UTF-8 diagnostic message for host logs, and `rc` maps deterministically to a `MerkleWasmError` code:

| `rc` | Error code | Rust `Error` variant | Meaning |
|---:|---|---|---|
| `-1` | `FORMAT` | `Error::Format` / `Error::Cbor` | Malformed `SH2` card, invalid `MKV1` envelope, invalid CBOR, bad UTF-8/JSON, or invalid hex. |
| `-2` | `NOT_FOUND` | `Error::NotFound` | Referenced manifest or child `MKV1` object is not loaded in `MerkleStore` (host fetches missing SHA-256 and retries via `shc2_put_object`). |
| `-3` | `INTEGRITY` | `Error::Integrity` | Content hash mismatch or internal integrity verification failure. |
| `-4` | `INTERNAL` | `Error::Io` / serialization / host | Internal serialization error or host-synthesized trap/allocation error. |

Hosts MUST act on `rc` / error code, never by parsing the diagnostic message. Release successful allocations using `dealloc(ptr, len)` while the instance remains usable. On a trap discard the instance and restore the pinned decoder, Base selection and verified objects before serving a new request.

## 3. Persistent engine lifecycle & object hydration

Unlike legacy per-card WASMs that required re-instantiating an arbitrary binary per scan, the single fixed `shc2-merkle-decode.wasm` is designed to stay **warm inside one persistent Web Worker** ([`src/merkle-worker.ts`](../src/merkle-worker.ts)):

1. **Pure data isolation:** Loaded `MKV1` objects are immutable, SHA-256-verified pure-data tables (schemas, CodeSystems, statistical priors, relational tables, declarative views, and static text models) — never executable code.
2. **Idempotent hydration:** Before calling `shc2_decode`, the host inspects the `SH2` header (`parseMerkleCardHeader` in pure TypeScript or `shc2_inspect_header`), resolves the manifest SHA-256, calls `shc2_inspect_manifest` to list its child hashes, checks `shc2_has_object` (or its local hydrated-hash set), fetches only missing `MKV1` blobs in parallel via `MerkleObjectFetcher`, verifies `SHA-256(bytes) == hash` in WebCrypto, and loads each missing blob once via `shc2_put_object`. The host compares the returned digest to the expected hash.
3. **Zero per-card decode state leak:** Each `shc2_decode` call operates solely on the supplied `SH2` bytes and the immutable content-addressed objects named by that card's manifest digest.

## 4. Card contents contract

The clinical interface represents card contents as a UTF-8 JSON object with at least one of the members `bundle` (a FHIR Bundle) and `shlink` (an embedded SMART Health Link). Either member can occur alone. A host may normalize a standalone Bundle into this envelope for presentation. The built-in [raw codec](../codecs/raw/FORMAT.md) returns arbitrary bytes and exposes clinical data only when the payload satisfies its JSON convention.

The FHIR codec preserves the selected JSON under [SH2 §1](fhir-codec/SPEC.md#1-design-principles), including array order, unknown members and exact numeric spellings. Object member order, string escapes and whitespace may change. The encoder requires unique member names. The catalog uses R4. Successful recovery of a JSON value establishes neither FHIR validity nor a match to a particular clinical definition.

### 4.1 Embedded link object (`shlink`)

When `"shlink"` is present, it MUST be a JSON object with:

| Field | Type | Required | Rule |
|---|---|---|---|
| `url` | `string` | Yes | Non-empty URL string (`https://` enforced by readers before fetching; see [`spec/linked-records.md`](linked-records.md)). |
| `key` | `string` | Yes | Non-empty unpadded base64url AES-256-GCM key string (43 chars for 32 raw bytes). |
| `exp` | `number` | No | Finite Unix timestamp in seconds. |
| `flag` | `string` | No | SMART Health Links flag string (e.g., `"U"`, `"L"`, `"P"`, `"LP"`). |
| `label` | `string` | No | Human-readable description of the linked record. |
| `v` | `integer` | No | SMART Health Links protocol version integer. |

## 5. Bundle references & subject rules

Every clinical FHIR `Bundle` carried in an SHC2 card satisfies:

1. `resourceType === "Bundle"` and `Array.isArray(entry)`.
2. An issuer MAY explicitly transform the Bundle before encoding. For example, [authorized ordering](../cards/order/README.md) may change positional references. Validate the selected content again. There is no transformation step in the ABI.
3. Preserve resource identifiers, references, array order, unknown fields and number spellings on the lossless path. Object member order, whitespace and equivalent string escapes can change.
4. **No positional rule:** Readers locate the subject `Patient` by following references (`Composition.subject`, or the clinical resources' `subject` references) rather than assuming index `0`.

## 6. Conformance rules

### 6.1 Rules for every codec

Every SHC2 codec (whether `fhir`, built-in `raw`, or a custom hash-addressed codec) MUST be:

- **Total:** For every byte sequence — including empty, truncated, or random input — the decoder returns a structured error status rather than reading/writing out of bounds or looping without bound.
- **Bounded:** Work, memory, and output size remain bounded under host runtime limits.
- **Deterministic:** Identical input bytes and `MKV1` object set ALWAYS produce byte-for-byte identical output across platforms and runtimes (zero host imports, no clock/randomness/threads).
- **Sandbox-safe:** A WASM implementation passes the static audit in Section 8 with zero imports and no start section.
- **Output-conformant:** Returns the output specified for its codec. Clinical readers apply Sections 4 and 5 to clinical contents.

### 6.2 Additional rules for canonical codecs (`canonical: true`)

Where a domain or legacy custom codec declares `canonical: true` in `registry.json` (or `shc_info()` under legacy `CODEC-ABI v0.2`):

- **Closed FHIR R4 derivative profiles:** Publishes closed FHIR R4 FSH `StructureDefinition` profiles (under `codecs/<name>/profiles/` in this repository).
- **Bit-for-bit idempotent round-trip:** Every representable dataset has one canonical wire encoding; non-canonical inputs are rejected rather than approximated.
- **Verified `codec-derived` summaries:** Derived clinical summaries carry `https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived`.

The shared FHIR codec has `canonical: false`. Its Pack and clinical conformance are independent. Strict and open profiles are checked by issuer tooling before encoding.

## 7. Host-policy resource limits

Hosts set operational limits on module size, card inputs, linked files, Pack size, linear memory, output size and execution time. These controls supplement the wire limits.

- A conformant untrusted-input reader host **MUST** enforce bounded execution across input size, pack size, linear memory, decoded output size, and wall-clock execution time.
- A conformant host **SHOULD** allow callers or deployments to configure these limits to match their environment so multi-megabyte linked records and large shared CodeSystem packs (including those shared across several card types) are not artificially blocked.
- In browser environments, a host **MUST** execute `shc2-merkle-decode.wasm` inside an isolated Web Worker (`src/merkle-worker.ts`) so decoding and Brotli pack unpacking never block the main UI thread and runaway operations can be terminated cleanly.

### 7.1 Reference implementation limits and gaps

The [SH2 expansion budgets](fhir-codec/SPEC.md#44-resource-limits) govern both encoders and decoders. Host policy can be stricter. An SH2 structural budget does not limit all memory used by the host, WASM engine, installed Packs or rendered records.

The [browser worker](../src/merkle-worker.ts) times out a decode request after 30 seconds including queue time, terminating the worker and rejecting its pending requests. That timer does not cover installation or downloads. The reference decoder module declares no linear memory maximum. The 2-second and 64 MiB values in [the separate host](../src/host.ts) are for other codec paths. They are not SH2 guarantees. A deployment must independently establish and test limits for untrusted inputs before claiming host conformance. In particular, the lab has not demonstrated a hard bound on peak memory across the complete reader pipeline.

## 8. Sandbox execution & static audit

### 8.1 Host execution sequence (`fhir`)

1. Verify `SHA-256(wasmBytes)` against the pinned `fhir` digest in `registry.json` before compiling.
2. Establish that this exact binary passed the static audit in §8.2. A controlled release may audit once and pin the audited digest. The lab runs this audit in [the build checks](../tools/docs-check.ts). The worker verifies the pinned bytes, checks imports and verifies required exports. It does not repeat the complete opcode audit.
3. Instantiate `shc2-merkle-decode.wasm` with `{}` imports in isolation. For a browser, use a Web Worker.
4. For each card (after transport decode, 2-byte check, and pre-decode authentication per [`spec/reader.md`](reader.md#1-fixed-check-order)):
   - Parse the `SH2` header (`parseMerkleCardHeader`) and resolve the manifest hash (full 32-byte hash or implicit Base).
   - Fetch the flat manifest and any missing child `MKV1` objects in parallel, verifying `SHA-256(bytes) == expected_hash` in WebCrypto before calling `shc2_put_object`.
   - Call `shc2_decode(card_ptr, card_len)` under host timeout and output-size checks, copy the UTF-8 result from `[shc2_result_ptr(), shc2_result_len()]`, and validate the decoded JSON.

### 8.2 Static audit rules & allowed opcodes

A host MUST reject any WASM module failing any of these static checks ([`src/wasm-audit.ts`](../src/wasm-audit.ts)):

- **Header & framing:** Valid WASM magic (`00 61 73 6D`), binary version `1`, every section well-formed and within bounds.
- **Imports (section 2):** Absent or 0 entries.
- **Start (section 8) & Tags / Exceptions (section 13):** Forbidden.
- **Memory (section 5):** Exactly 1 memory; NOT shared (`flags & 2 == 0`); NOT `memory64` (`flags & 4 == 0`).
- **Exports (section 7):** Every export name and kind MUST match the exact allowlist for the binary kind (`shc2-merkle-decode`, `shc2-merkle-encode`, `VERIFY-ABI v0.1`, or legacy `CODEC-ABI v0.2`).
- **Value types:** WebAssembly 1.0 numeric types only (`i32`, `i64`, `f32`, `f64`). No `v128` or reference types (`funcref`, `externref`).
- **Allowed instructions:** Standard WebAssembly 1.0 control flow (`call_indirect` table `0` only), parametric/variable, linear memory (`memory.size`/`memory.grow` memory `0` only), numeric ops, sign-extension (`0xC0..0xC4`), non-trapping float-to-int truncations (`0xFC 0..7`), and memory-only bulk-memory (`0xFC 8..11`, memory `0` only).
- **Explicitly forbidden instructions:** Table bulk-memory & reference-type ops (`0xFC 12..17`, `0x1C`, `0x25`/`0x26`, `0xD0..0xD2`), SIMD (`0xFD`), threads/atomics (`0xFE`), tail calls, exception handling, and unknown opcodes.

## 9. Historical & optional escape-hatch appendix: Legacy `CODEC-ABI v0.2`

Before Merkle v1 unified all clinical domains behind one fixed engine (`id: 2`) and pure-data `MKV1` packs, SHC2 supported per-domain standalone WebAssembly codecs via `CODEC-ABI v0.2` (`src/host.ts`, `src/worker-host.ts`, `src/wasm-audit.ts` `mode: "codec"`).

- **Exports:** `memory`, `shc_alloc(len) -> ptr`, `shc_decode(ptr, len) -> record_ptr`, `shc_info() -> record_ptr`, and optional `shc_encode(ptr, len) -> record_ptr`, returning a 12-byte little-endian `{ status: i32 (0..3), out_ptr: u32, out_len: u32 }` record.
- **Current status.** No per-domain modules ship with the shared catalog. Optional support for custom modules is a separate host policy. The host must verify the module digest and apply the appropriate ABI checks before execution.
