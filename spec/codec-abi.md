# Merkle v1 WASM Engine ABI (`shc2-merkle`)

Standing: Normative

This specification defines the live WebAssembly Engine ABI implemented by the unified `shc2-merkle` codec (`id: 2`, [`crates/shc2-merkle/src/lib.rs`](../crates/shc2-merkle/src/lib.rs)), its typed TypeScript host ([`src/merkle-wasm.ts`](../src/merkle-wasm.ts)), its persistent browser Web Worker host ([`src/merkle-worker.ts`](../src/merkle-worker.ts)), and the static WASM sandbox audit ([`src/wasm-audit.ts`](../src/wasm-audit.ts)). Section 9 documents the legacy `CODEC-ABI v0.2` interface as an optional historical escape hatch for hash-addressed standalone WASMs.

## 1. Binary builds, module requirements & exports

Under Merkle v1, readers never execute arbitrary per-card or per-domain WebAssembly. Instead, a single fixed, domain-agnostic engine compiles into two minimal zero-import binaries:

| Artifact | Path | Raw size | Brotli size | Intended consumer |
|---|---|---:|---:|---|
| **Decoder WASM** (`id: 2`) | `web/generated/wasm/shc2-merkle-decode.wasm` | `~750 KiB` (`767,512 B`) | `~226 KiB` (`231,302 B`) | Readers, wallets, viewers (decode-only, zero Brotli compressor, zero `prepare()`/`encode()` code). |
| **Encoder WASM** | `web/generated/wasm/shc2-merkle-encode.wasm` | `~918 KiB` (`940,423 B`) | `~275 KiB` (`281,620 B`) | Senders, issuers, Compose workbench (superset adding `shc2_encode` and `shc2_prepare`). |

Every conformant `shc2-merkle` WebAssembly binary MUST be a single WebAssembly binary version 1 module with:

- **Zero imports** (import section absent or containing 0 entries).
- **No start section** (section id `8` MUST be absent).
- **Exactly one linear memory**, unshared, 32-bit (not `memory64`).
- **No unexpected exports** outside the exact tables below (enforced by `tools/docs-check.ts` and [`src/wasm-audit.ts`](../src/wasm-audit.ts)).

### 1.1 Decoder exports (`shc2-merkle-decode.wasm`, exact set of 12)

| Export | Kind | Signature | Meaning |
|---|---|---|---|
| `memory` | Memory (`2`) | linear memory | Single unshared 32-bit linear memory. |
| `alloc` | Function (`0`) | `(len: i32) -> i32` | Allocates `len` writable bytes (minimum capacity 1) in linear memory and returns their byte offset. |
| `dealloc` | Function (`0`) | `(ptr: i32, len: i32) -> ()` | Releases a buffer previously allocated by `alloc(len)`. |
| `shc2_result_ptr` | Function (`0`) | `() -> i32` | Byte offset of the shared result buffer populated by the most recent `shc2_*` call. |
| `shc2_result_len` | Function (`0`) | `() -> i32` | Byte length of the shared result buffer populated by the most recent `shc2_*` call. |
| `shc2_put_object` | Function (`0`) | `(ptr: i32, len: i32) -> i32` | Validates an `MKV1` envelope header, verifies/computes `SHA-256(raw_bytes)`, stores the object in the engine's in-memory `MerkleStore`, and writes the 64-byte lowercase hex SHA-256 to the result buffer (returns `64` on success). |
| `shc2_has_object` | Function (`0`) | `(hash_ptr: i32, hash_len: i32) -> i32` | Returns `1` if the 64-char hex SHA-256 object is loaded in the engine's `MerkleStore`, `0` if absent, or `< 0` on invalid hash hex. |
| `shc2_register_alias` | Function (`0`) | `(alias: i32, hash_ptr: i32, hash_len: i32) -> i32` | Maps a 1-byte manifest alias (`1..=255`) to a 64-char hex manifest SHA-256 for `hashMode = 1` cards. Returns `0` on success. |
| `shc2_set_a0_baseline` | Function (`0`) | `(hash_ptr: i32, hash_len: i32) -> i32` | Registers the A0 universal baseline manifest SHA-256 used by `hashMode = 0` (`none0`) cards. Returns `0` on success. |
| `shc2_inspect_header` | Function (`0`) | `(card_ptr: i32, card_len: i32) -> i32` | Parses an `SH2` card header without requiring loaded packs and writes a JSON header summary (`magic`, `hashMode`, `manifestHash`, `manifestPrefix16`, `manifestAlias`, `flags`, byte lengths) to the result buffer. |
| `shc2_inspect_manifest` | Function (`0`) | `(ptr: i32, len: i32) -> i32` | Parses a raw `MKV1` manifest object (`kind = 1`) and writes a JSON object (`{ id, schema, dict, text_model, vocab, prior, table, view }`) listing all referenced child SHA-256 hashes. |
| `shc2_decode` | Function (`0`) | `(card_ptr: i32, card_len: i32) -> i32` | Decodes an `SH2` card payload using objects loaded in `MerkleStore` and writes minified UTF-8 JSON card contents to the result buffer. |

### 1.2 Encoder-only exports (`shc2-merkle-encode.wasm`, superset of 14)

`shc2-merkle-encode.wasm` exports all 12 decoder exports above plus:

| Export | Kind | Signature | Meaning |
|---|---|---|---|
| `shc2_encode` | Function (`0`) | `(json_ptr: i32, json_len: i32, manifest_ptr: i32, manifest_len: i32, flags: i32) -> i32` | Encodes UTF-8 JSON card contents against the given 64-char hex manifest SHA-256 (or empty/null for A0 baseline) and `frame_flags` bitmask (`0` = automatic `A4` with manifest or `A0` without), writing raw `SH2` card payload bytes to the result buffer. |
| `shc2_prepare` | Function (`0`) | `(json_ptr: i32, json_len: i32, policy_ptr: i32, policy_len: i32) -> i32` | Applies optional deterministic sender-side preparation/thinning (`PreparePolicy` JSON, or empty for `PreparePolicy::compact()`) upstream of lossless encoding and writes the prepared JSON document to the result buffer. |

## 2. Result buffer & status codes

Every `shc2_*` function returns a signed 32-bit integer `rc`:

- **`rc >= 0` (success):** For `shc2_has_object`, `rc` is boolean `0` or `1`. For all other functions, `rc` is the byte length of the output placed in the engine's internal result buffer, read immediately via `shc2_result_ptr()` and `shc2_result_len()`.
- **`rc < 0` (error):** The result buffer holds a short UTF-8 diagnostic message for host logs, and `rc` maps deterministically to a `MerkleWasmError` code:

| `rc` | Error code | Rust `Error` variant | Meaning |
|---:|---|---|---|
| `-1` | `FORMAT` | `Error::Format` / `Error::Cbor` | Malformed `SH2` card, invalid `MKV1` envelope, invalid CBOR, bad UTF-8/JSON, or invalid hex/alias. |
| `-2` | `NOT_FOUND` | `Error::NotFound` | Referenced manifest or child `MKV1` object is not loaded in `MerkleStore` (host fetches missing SHA-256 and retries via `shc2_put_object`). |
| `-3` | `INTEGRITY` | `Error::Integrity` | Content hash mismatch or internal integrity verification failure. |
| `-4` | `INTERNAL` | `Error::Io` / serialization / host | Internal serialization error or host-synthesized trap/allocation error. |

Hosts MUST act on `rc` / error code, never by parsing the diagnostic message. Buffers passed into WASM via `alloc(len)` MUST be released in a `finally` block via `dealloc(ptr, len)`.

## 3. Persistent engine lifecycle & object hydration

Unlike legacy per-card WASMs that required re-instantiating an arbitrary binary per scan, the single fixed `shc2-merkle-decode.wasm` is designed to stay **warm inside one persistent Web Worker** ([`src/merkle-worker.ts`](../src/merkle-worker.ts)):

1. **Pure data isolation:** Loaded `MKV1` objects are immutable, SHA-256-verified pure-data tables (schemas, CodeSystems, statistical priors, relational tables, declarative views, and static text models) — never executable code.
2. **Idempotent hydration:** Before calling `shc2_decode`, the host inspects the `SH2` header (`parseMerkleCardHeader` in pure TypeScript or `shc2_inspect_header`), resolves the manifest SHA-256, calls `shc2_inspect_manifest` to list its child hashes, checks `shc2_has_object` (or its local hydrated-hash set), fetches only missing `MKV1` blobs in parallel via `MerkleObjectFetcher`, verifies `SHA-256(bytes) == hash` in WebCrypto, and loads each missing blob once via `shc2_put_object` (which also re-verifies SHA-256 inside WASM).
3. **Zero per-card decode state leak:** Each `shc2_decode` call operates solely on the supplied `SH2` bytes and the immutable content-addressed objects named by that card's manifest digest.

## 4. Card contents contract

Every SHC2 card carries the single universal card-contents JSON envelope on both encode and decode:

```json
{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }
```

On success, decoding emits deterministic UTF-8 JSON satisfying:

- Root value is a JSON object containing at least one of `"bundle"` (a valid FHIR `Bundle`) or `"shlink"` (an embedded SMART Health Link object). *(Note: `shc2-merkle` itself is a lossless general JSON/FHIR codec capable of encoding both `{ "bundle", "shlink" }` card-contents envelopes and standalone FHIR `Bundle` objects; SHC2 card hosts normalize decoded `Bundle` objects cleanly into `{ bundle }` when needed and require `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` for clinical card flows.)*
- When both `"bundle"` and `"shlink"` are present, `"bundle"` appears before `"shlink"`.
- Because `shc2-merkle` is 100% lossless by construction (`SPEC.md` §1), arbitrary FHIR versions (R4, R4B, R5, R6), unknown elements, extensions, and narratives round-trip identically without silent dropping or coercion.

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
2. **Optional `resource:N` reference compaction (`prepare()`):** Senders optimizing for QR density MAY run `shc2_prepare` / `prepareBundle()` (`src/prepare.ts`) upstream of lossless `shc2-merkle` encoding to rewrite internal `urn:uuid:*` or `ResourceType/id` references into compact `resource:N` `fullUrl`s and strip redundant resource `id`s while preserving all clinical facts.
3. **Lossless original-ID preservation:** Because `shc2-merkle` is lossless (`canonical: false`, `preserveOriginalIds: true`), senders that need verbatim original `fullUrl`s, relative references, or resource IDs simply omit `prepare()` (or configure `refRewrite: "none"`); the engine preserves every byte of the input Bundle verbatim.
4. **No positional rule:** Readers locate the subject `Patient` by following references (`Composition.subject`, or the clinical resources' `subject` references) rather than assuming index `0`.

## 6. Conformance rules

### 6.1 Rules for every codec

Every SHC2 codec (whether `shc2-merkle`, built-in `raw`, or a custom hash-addressed codec) MUST be:

- **Total:** For every byte sequence — including empty, truncated, or random input — the decoder returns a structured error status rather than reading/writing out of bounds or looping without bound.
- **Bounded:** Work, memory, and output size remain bounded under host runtime limits.
- **Deterministic:** Identical input bytes and `MKV1` object set ALWAYS produce byte-for-byte identical output across platforms and runtimes (zero host imports, no clock/randomness/threads).
- **Sandbox-safe:** Passes the static WASM audit (Section 8) with zero imports and no start section.
- **Output-conformant:** Satisfies Sections 4 and 5.

### 6.2 Additional rules for canonical codecs (`canonical: true`)

Where a domain or legacy custom codec declares `canonical: true` in `registry.json` (or `shc_info()` under legacy `CODEC-ABI v0.2`):

- **Closed FHIR R4 derivative profiles:** Publishes closed FHIR R4 FSH `StructureDefinition` profiles mirrored 1:1 in `model.d.ts` and `model.schema.json`.
- **Bit-for-bit idempotent round-trip:** Every representable dataset has one canonical wire encoding; non-canonical inputs are rejected rather than approximated.
- **Verified `codec-derived` summaries:** Derived clinical summaries carry `https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived`.

Under Merkle v1, `shc2-merkle` (`id: 2`) is declared `canonical: false` because it is a lossless open-world FHIR codec; closed clinical domain profiles are enforced at authoring/validation time via FSH profiles and sender-side `prepare()` / `budget.ts` policies rather than by rejecting open-world extensions in the decoder.

## 7. Host-policy resource limits

Resource limits (WASM size, card input size, linked-record input size, `MKV1` pack size, linear memory, output size, and execution timeout) are **host and implementer policy decisions**, not fixed protocol ceilings.

- A conformant untrusted-input reader host **MUST** enforce bounded execution across input size, pack size, linear memory, decoded output size, and wall-clock execution time.
- A conformant host **SHOULD** allow callers or deployments to configure these limits to match their environment so multi-megabyte linked records and large shared CodeSystem packs (such as `8.1 MB` atomic terminologies) are not artificially blocked.
- In browser environments, a host **MUST** execute `shc2-merkle-decode.wasm` inside an isolated Web Worker (`src/merkle-worker.ts`) so decoding and Brotli pack unpacking never block the main UI thread and runaway operations can be terminated cleanly.

### 7.1 Recommended default profiles

| Limit | Untrusted QR web viewer defaults *(reference host)* | Constrained / embedded reader *(illustrative)* | Server / EHR ingestion host *(illustrative)* |
|---|---|---|---|
| Engine WASM size (`maxModuleBytes`) | `16 MiB` (`shc2-merkle-decode.wasm` is `750 KiB` raw / `226 KiB` `.br`) | `2 MiB` | `64 MiB` |
| QR / link input (`maxInputBytes`) | `4,096 B` | `4,096 B` | `4,096 B` |
| Linked-record input (`linkedInputBytes`) | `16 MiB` (`16,777,216 B`) | `1 MiB` | `64 MiB` |
| Linear memory (`maxMemoryPages` / `maxMemoryBytes`) | `1,024` pages (`64 MiB`, expandable for full atomic vocabs) | `256` pages (`16 MiB`) | `4,096` pages (`256 MiB`) |
| Decoded output (`maxOutputBytes`) | `32 MiB` (`33,554,432 B`) | `4 MiB` | `128 MiB` |
| Wall-clock timeout (`timeoutMs`) | `2,000 ms` per decode | `1,000 ms` | `10,000 ms` |

## 8. Sandbox execution & static audit

### 8.1 Host execution sequence (`shc2-merkle`)

1. Verify `SHA-256(wasmBytes)` against the pinned `shc2-merkle` digest in `registry.json` (`ac1375dc…`) before compiling.
2. Run static WASM audit (`auditWasm` in [`src/wasm-audit.ts`](../src/wasm-audit.ts)) verifying zero imports, no start section, no forbidden opcodes, and exact Merkle export allowlist (Section 1.1 / 1.2).
3. Instantiate `shc2-merkle-decode.wasm` inside the persistent Web Worker with `{}` imports.
4. For each card (after transport decode, 2-byte check, and pre-decode authentication per [`spec/reader.md`](reader.md#1-fixed-check-order)):
   - Parse the `SH2` header (`parseMerkleCardHeader`) and resolve the manifest hash (full 32-byte hash, 16-byte prefix, 1-byte registered alias, or A0 baseline).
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
- **Current status:** No legacy per-domain WASMs are shipped or executed by the live `lab.smarthealth.cards` reader (retired v0 demo QRs are recognized strictly by exact SHA-256 lookup without executing per-card WASM). `CODEC-ABI v0.2` remains supported in [`src/wasm-audit.ts`](../src/wasm-audit.ts) and [`src/host.ts`](../src/host.ts) solely as an optional escape hatch for experimental hash-addressed (`0x00 || sha256`) custom WASM codecs outside `shc2-merkle`. New domains SHOULD publish pure-data `MKV1` packs ([`spec/merkle-v1/EXTENDING.md`](merkle-v1/EXTENDING.md)) instead of custom WASM.
