# Codec Interface (`CODEC-ABI v0.2`)

Standing: Normative

A codec is a self-contained WebAssembly module that decodes `codec_input` bytes into `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card contents and optionally encodes that same `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` envelope back to `codec_input` bytes. Reference host implementation: [`src/host.ts`](../src/host.ts), [`src/worker-host.ts`](../src/worker-host.ts), and [`src/wasm-audit.ts`](../src/wasm-audit.ts).

## 1. Module requirements & exports

A conformant codec MUST be a single WebAssembly binary version 1 module with:

- **Zero imports** (import section absent or containing 0 entries).
- **No start section** (section id 8 MUST be absent).
- **Exactly one linear memory**, unshared, 32-bit (not `memory64`). Declaring a static memory maximum is optional at the protocol level; memory ceilings are enforced as host runtime/audit policy (Section 7).
- **No unexpected exports** outside the table below.

| Export | Kind | Signature | Required | Meaning |
|---|---|---|---|---|
| `memory` | Memory (2) | linear memory | Yes | Single unshared 32-bit linear memory (declared maximum optional at the protocol level; enforced by host policy if configured). |
| `shc_alloc` | Function (0) | `(len: i32) -> i32` | Yes | Allocates `len` writable bytes and returns their pointer, or `0` on failure. `shc_alloc(0)` MUST return a valid non-zero pointer. |
| `shc_decode` | Function (0) | `(ptr: i32, len: i32) -> i32` | Yes | Decodes the `len` bytes at `ptr`. Returns a pointer to a 12-byte result record. |
| `shc_info` | Function (0) | `() -> i32` | Yes | Returns a pointer to a 12-byte result record (`status = 0`, `out_len <= 4096`) containing codec metadata JSON. |
| `shc_encode` | Function (0) | `(ptr: i32, len: i32) -> i32` | No | Encodes a UTF-8 `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card-contents JSON envelope at `ptr` into `codec_input` bytes, returning a 12-byte result record. |

## 2. Result record & status codes

`shc_decode`, `shc_encode`, and `shc_info` each return a byte offset in `memory` pointing to a 12-byte little-endian result record:

| Offset | Type | Field | Meaning |
|---:|---|---|---|
| `0` | `i32` | `status` | Result status code (`0..3`). |
| `4` | `u32` | `out_ptr` | Byte offset of output in `memory`. |
| `8` | `u32` | `out_len` | Byte length of output in `memory`. |

| Status | Name | Meaning | Output bytes |
|---:|---|---|---|
| `0` | `OK` | Operation succeeded. | Valid UTF-8 JSON (for `shc_decode` / `shc_info`) or raw `codec_input` bytes (for `shc_encode`). |
| `1` | `MALFORMED` | Input is not a valid encoding (or model) for this codec. | Short UTF-8 diagnostic message for logs. |
| `2` | `UNSUPPORTED` | Input uses a wire version or feature this module does not implement. | Short UTF-8 diagnostic message. |
| `3` | `LIMIT` | Input is valid, but exceeds the codec's internal bounds. | Short UTF-8 diagnostic message. |

Hosts MUST act on `status`, never by parsing the diagnostic message. In addition, the host synthesizes:

- `MALFORMED` when a codec traps (e.g., `WebAssembly.RuntimeError` during instantiation, `shc_alloc`, or `shc_decode`) in both direct and Worker execution.
- `LIMIT` when `shc_alloc` returns `0` or when execution exceeds the host's wall-clock timeout.
- `HOST` when the module fails static audit, violates ABI framing (bad pointer, out-of-bounds record or output range, invalid UTF-8, invalid JSON, output contract violation), exceeds host policy module/input/memory/output caps, or returns a status outside `0..3`.

## 3. Metadata export: `shc_info()`

Every codec MUST export `shc_info() -> i32`, invoked by the host on a fresh instance. It MUST return `status = 0` with `out_len <= 4096` UTF-8 JSON bytes representing a JSON object with the following fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `abi` | `string` | Yes | ABI version string: `"0.2"`. Hosts MUST reject unsupported values. |
| `name` | `string` | Yes | Non-empty codec identifier slug (e.g., `"cycle-log"`, `"fhir-generic"`). |
| `version` | `string` | Yes | Non-empty codec version string (e.g., `"0.2.0"`). |
| `fhirVersion` | `string` | Yes | FHIR version emitted by the codec (e.g., `"4.0.1"`, or `"any"` for multi-version codecs). |
| `bundleType` | `string` | No | FHIR `Bundle.type` emitted by the codec (e.g., `"collection"`, `"document"`, or `"any"`). |
| `canonical` | `boolean \| string` | No | Whether the codec conforms to the canonical codec rules (Section 6.2), or a canonical URI. |
| `preserveOriginalIds` | `boolean` | No | When `true`, declares the baseline exception allowing preserved original Bundle `fullUrl`s and relative references (Section 5.1). |
| `profileHints` | `string[]` | No | Canonical URLs of FHIR profiles the output conforms to. |
| `maxMemoryPages` | `integer >= 1` | No | Advisory declared maximum memory in 64 KiB pages. |
| `hasEncode` | `boolean` | No | Whether `shc_encode` is exported. |

## 4. Card contents contract

Every codec unconditionally speaks the single universal card-contents JSON envelope on both `shc_encode` and `shc_decode`:

```json
{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }
```

On `status = 0`, `shc_decode` MUST emit minified UTF-8 JSON with a deterministic key order satisfying:

- Root value is a JSON object containing at least one of `"bundle"` (a valid FHIR `Bundle`) or `"shlink"` (an embedded SMART Health Link object).
- No other top-level keys are permitted; bare top-level `{ "resourceType": "Bundle", ... }` objects MUST be rejected by the host with `HOST` on decode and by `shc_encode` with `MALFORMED`.
- When both `"bundle"` and `"shlink"` are present, `"bundle"` appears before `"shlink"`.
- The `Bundle.type` and FHIR version are defined by the codec and declared in `shc_info()`.

### 4.1 Embedded link object (`shlink`)

When `"shlink"` is present, it MUST be a JSON object with:

| Field | Type | Required | Rule |
|---|---|---|---|
| `url` | `string` | Yes | Non-empty URL string. |
| `key` | `string` | Yes | Non-empty base64url AES-256-GCM key string (43 unpadded chars for 32 raw bytes). |
| `exp` | `number` | No | Finite Unix timestamp in seconds. |
| `flag` | `string` | No | SMART Health Links flag string (e.g., `"U"`, `"L"`, `"P"`, `"LP"`). |
| `label` | `string` | No | Human-readable description of the linked record. |
| `v` | `integer` | No | SMART Health Links protocol version integer. |

## 5. Bundle references & subject rules

Every decoded FHIR `Bundle` MUST satisfy:

1. `resourceType === "Bundle"` and `Array.isArray(entry)`.
2. **Absolute `resource:N` `fullUrl`s:** Every `entry[i].fullUrl` MUST match `^resource:\d+$` with no duplicate `fullUrl` values across entries.
3. **Internal references:** Every internal `reference` string MUST use one of those `resource:N` values, and every `resource:N` reference MUST resolve to an existing `entry[].fullUrl`. Relative FHIR references matching `^[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]+$` MUST NOT be emitted.
4. **No positional rule:** This interface imposes no requirement on which entry appears at index `0` (for example, a `document` Bundle places its `Composition` first per FHIR). A reader locates the subject `Patient` by following references (`Composition.subject`, or the clinical resources' `subject` references).
5. **Subject Patient replacement:** A codec whose profile carries no patient identity (or whose sender omitted identity fields) emits a minimal valid `Patient` resource conforming to its profile rather than omitting the subject. A host that already knows who the card belongs to MAY replace the subject `Patient` entry.

### 5.1 Declared baseline exception (`preserveOriginalIds`)

A non-canonical baseline codec whose purpose is lossless transport of arbitrary FHIR Bundles (such as `fhir-generic` when encoded with `preserveIds: true`) MAY declare `"preserveOriginalIds": true` in `shc_info()`. When a codec declares `preserveOriginalIds: true`, the host relaxes rules 2 and 3 above (skipping strict `resource:N` `fullUrl` and relative-reference rejection) while still requiring a valid `{ "resourceType": "Bundle", "entry": [...] }`.

Canonical codecs MUST NOT declare `preserveOriginalIds: true`.

## 6. Codec conformance classes

Any codec may be registered or hash-addressed ([`spec/registry.md`](registry.md)). Conformance rules split into universal rules required of every codec and additional rules required of codecs declared `canonical: true`.

### 6.1 Rules for every codec

Every codec (canonical or non-canonical) MUST be:

- **Total:** For every byte sequence — including empty, truncated, or random input — the codec returns a status code (`0..3`). It MUST NOT trap, read or write out of bounds, or loop without bound.
- **Bounded:** Work, memory, and output size are bounded for every input. Worst-case bounds are documented.
- **Deterministic:** Identical input bytes ALWAYS produce byte-for-byte identical output bytes across platforms and runtimes (no host imports, no randomness/clock/threads, and canonical IEEE-754 deterministic behavior where floating-point instructions are used).
- **Bounded stack:** Recursion depth and linear-memory stack usage are bounded for every input so the WASM shadow stack never overflows silently.
- **Sandbox-safe:** Passes the static audit (Section 8) with zero imports and no start function.
- **Output-conformant:** Satisfies Sections 4 and 5.

### 6.2 Additional rules for canonical codecs (`canonical: true`)

A codec declared `canonical: true` MUST additionally satisfy:

- **Closed FHIR R4 derivative profiles:** Publishes closed FHIR R4 FSH `StructureDefinition` profiles mirrored 1:1 in `model.d.ts` and derived JSON Schema (`model.schema.json`), alongside wire-format (`FORMAT.md`) and FHIR mapping (`MAPPING.md`) specifications. Both `shc_encode` and `shc_decode` speak `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` strictly conforming to those closed profiles.
- **Bit-for-bit idempotent round-trip:** Every representable dataset has exactly one valid wire encoding (`shc_encode(shc_decode(wire)) === wire`). If `shc_decode` accepts a byte sequence, re-encoding its decoded output produces the exact same bytes bit-for-bit; non-canonical byte sequences MUST be rejected with `MALFORMED`.
- **Optional verified `codec-derived` summaries:** Where a codec deterministically computes derived clinical summaries (such as pharmacogenomic guidance or glucose statistics), every derived resource MUST be tagged with `https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived`. On `shc_encode`, the encoder MUST recompute any provided `codec-derived` resource from the source facts and verify exact mathematical equality, refusing stale or tampered derived summaries with `MALFORMED`.
- **Refuse rather than approximate:** `shc_encode` MUST refuse with `MALFORMED` (and a diagnostic naming the problem) any input outside its closed profile — including unknown keys, unsupported primitive extensions, unrepresentable values, or precision loss — rather than silently dropping or approximating facts.
- **External projectors for open EHR Bundles:** Projecting an arbitrary open-world EHR FHIR Bundle into a canonical codec's closed profile is performed outside the WebAssembly codec by an explicit caller-side projector (such as `from-bundle.ts`), keeping the codec itself strict and lossless.

## 7. Host-policy resource limits

Resource limits (module size, card input size, linked-record input size, output size, linear memory, and execution timeout) are **host and implementer policy decisions**, not fixed protocol ceilings. Protocol wire widths (codec IDs, signature lengths, string/array counts) use unbounded canonical LEB128 so the wire format scales naturally to orders-of-magnitude larger records, while untrusted QR readers enforce bounded execution as host policy.

- A conformant untrusted-input reader host **MUST** enforce bounded execution across all six dimensions (module size, input size, declared/live memory, decoded output size, and wall-clock execution time) before and during codec execution.
- A conformant host **SHOULD** allow callers or deployments to configure these limits to match their environment and threat profile so legitimate future codecs (such as large terminology packs or multi-megabyte linked records) and sender-side encoding (`encodeCodec`) are not artificially blocked.
- In browser environments, a host **MUST** execute every untrusted codec run (both QR/link cards and linked records, whether registered or hash-addressed) inside an isolated Web Worker (or equivalent preemptible sandbox) so a runaway module can be forcibly terminated on timeout.

### 7.1 Recommended default profiles

| Limit | Untrusted QR web viewer defaults *(reference host)* | Constrained / embedded reader *(illustrative)* | Server / EHR ingestion host *(illustrative)* |
|---|---|---|---|
| Module size (`maxModuleBytes`) | `16 MiB` (`16,777,216 B`) | `2 MiB` | `64 MiB` |
| QR / link input (`maxInputBytes`) | `4,096 B` | `4,096 B` | `4,096 B` |
| Linked-record input (`linkedInputBytes`) | `16 MiB` (`16,777,216 B`) | `1 MiB` | `64 MiB` |
| Linear memory (`maxMemoryPages` / `maxMemoryBytes`) | `1,024` pages (`64 MiB`) | `256` pages (`16 MiB`) | `4,096` pages (`256 MiB`) |
| Decoded output (`maxOutputBytes`) | `32 MiB` (`33,554,432 B`) | `4 MiB` | `128 MiB` |
| Wall-clock timeout (`timeoutMs`) | `2,000 ms` | `1,000 ms` | `10,000 ms` |
| `shc_info()` output (`INFO_MAX_BYTES`) | `4,096 B` | `4,096 B` | `4,096 B` |

Module-size and memory ceilings are a **host runtime policy**, not a protocol invariant. Default static protocol auditing (`auditWasm`) imposes neither a hardcoded module-size ceiling (`maxModuleBytes: Infinity`) nor a hardcoded memory ceiling (`maxMemoryPages: Infinity`). Hosts that enforce finite policy limits check module size, initial/declared memory pages (with optional `requireDeclaredMemoryMax`), and live runtime linear memory (`memory.buffer.byteLength <= maxMemoryBytes`), while sender-side encoding (`encodeCodec`) does not apply the 64 MiB untrusted-reader cap unless the caller explicitly requests one.

## 8. Sandbox execution & static audit

### 8.1 Host execution sequence

For each card, a host MUST:

1. Check `wasm.length <= maxModuleBytes` and `input.length <= maxInputBytes`.
2. Run the static WASM audit (Section 8.2) and verify `hasStartSection(wasm) === false`.
3. Compile the module and verify `WebAssembly.Module.imports(module).length === 0`.
4. Create a **fresh instance** with `{}` imports for every card so zero state carries over between cards.
5. Verify required exports (`memory`, `shc_alloc`, `shc_decode`).
6. Call `shc_alloc(input.length)` once, check non-zero pointer and bounds, copy `input` into `memory`, and call `shc_decode(ptr, input.length)` once (with hard timeout enforcement in an isolated Worker where supported).
7. Check live `memory.buffer.byteLength <= maxMemoryBytes`, check the 12-byte result record is in bounds, check `out_len <= maxOutputBytes` and `out_ptr + out_len <= memoryBytes`, and decode UTF-8 fatally.
8. On `status === 0`, read `shc_info()` on a fresh instance, validate the JSON output against Sections 4 and 5 (respecting `preserveOriginalIds`), and return the validated result.

### 8.2 Static audit rules & allowed opcodes

A host MUST reject any module failing any of these static checks ([`src/wasm-audit.ts`](../src/wasm-audit.ts)):

- **Header & framing:** Valid WASM magic (`00 61 73 6D`), binary version `1`, every section well-formed and within bounds.
- **Imports (section 2):** Absent or 0 entries.
- **Start (section 8) & Tags / Exceptions (section 13):** Forbidden.
- **Memory (section 5):** Exactly 1 memory; NOT shared (`flags & 2 == 0`); NOT memory64 (`flags & 4 == 0`). No static memory maximum or module-size ceiling is required by the protocol (`maxMemoryPages` and `maxModuleBytes` both default to `Infinity`); when a host configures a finite `maxMemoryPages` policy, initial pages (and declared maximum pages, if present) MUST be `<= maxMemoryPages`, and hosts may additionally set `requireDeclaredMemoryMax: true` to require `flags & 1 != 0`.
- **Exports (section 7):** Every export name and kind MUST be in the allowed CODEC-ABI set (`memory` kind 2; `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info` kind 0).
- **Value types (sections 1, 6, 10, blocktypes):** WebAssembly 1.0 numeric types only: `i32` (`0x7F`), `i64` (`0x7E`), `f32` (`0x7D`), and `f64` (`0x7C`). No `v128` or reference types (`funcref`, `externref`).
- **Allowed instructions** (all globals init expressions and every function body):
  - Control: `unreachable` (`0x00`), `nop` (`0x01`), `block`/`loop`/`if` (`0x02..0x04`, void / numeric / multi-value type index), `else` (`0x05`), `end` (`0x0B`), `br`/`br_if`/`br_table` (`0x0C..0x0E`), `return` (`0x0F`), `call` (`0x10`), `call_indirect` (`0x11`, **table index `0` only**).
  - Parametric & variable: `drop` (`0x1A`), `select` (`0x1B`), `local.*` / `global.*` (`0x20..0x24`, mutable globals allowed).
  - Linear memory: WebAssembly 1.0 loads/stores (`0x28..0x3E`, including `f32`/`f64` loads/stores), `memory.size` (`0x3F`, memory index `0` only), `memory.grow` (`0x40`, memory index `0` only).
  - Numeric constants, comparisons, arithmetic, conversions, sign-extension, and saturating truncations: `i32.const` (`0x41`), `i64.const` (`0x42`), `f32.const` (`0x43`), `f64.const` (`0x44`), numeric comparisons (`0x45..0x66`), numeric arithmetic (`0x67..0xA6`), numeric conversions and reinterprets (`0xA7..0xBF`), sign-extension ops (`0xC0..0xC4`), and non-trapping saturating float-to-int truncations (`0xFC 0..7`).
  - Bulk-memory (**memory instructions only**): `0xFC 8` (`memory.init`, memory index `0` only), `0xFC 9` (`data.drop`), `0xFC 10` (`memory.copy`, dst/src memory index `0` only), `0xFC 11` (`memory.fill`, memory index `0` only).
- **Explicitly forbidden instructions:**
  - Table bulk-memory & reference-type instructions: `0xFC 12` (`table.init`), `0xFC 13` (`elem.drop`), `0xFC 14` (`table.copy`), `0xFC 15..17`, `0x1C` (typed `select`), `0x25`/`0x26` (`table.get`/`table.set`), `0xD0..0xD2`.
  - SIMD (`0xFD`), threads/atomics (`0xFE`), tail calls, exception handling, and any unknown opcode.
