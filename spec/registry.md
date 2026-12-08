# Codec Registry and Hash Addressing

Standing: Normative

This specification defines how codecs are named, pinned, admitted to the registry, and resolved by readers. Reference implementation: [`src/registry.ts`](../src/registry.ts) and [`registry.json`](../registry.json).

## 1. Two ways to name a codec

Every card body begins with a codec reference ([`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)):

1. **Registered codec (`id` in `1..119` or `id >= 128`):** Named by a positive integer identifier assigned in `registry.json` (ids `1..119` take 1 byte in canonical ULEB128; ids `>= 128` take 2 or more bytes). Codepoints `120..127` (`0x78..0x7F`) are **reserved exclusively for future hash-addressed codec algorithms** ([`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)) and MUST NOT be assigned in `registry.json`.
2. **Hash-addressed codec (`0x00 || sha256(32 B)`):** Named directly by the 32-byte SHA-256 digest of its WebAssembly module bytes. Anyone can deploy and use a hash-addressed codec without central registration.

## 2. `registry.json` schema

`registry.json` is a UTF-8 JSON object containing a required `codecs` array (and an optional `note` string):

```json
{
  "note": "...",
  "codecs": [
    {
      "id": 1,
      "name": "raw-json",
      "module": "codecs/raw-json/raw-json.wasm",
      "format": "codecs/raw-json/FORMAT.md",
      "canonical": false,
      "summary": "...",
      "sha256": "<64 lowercase hex characters>"
    },
    {
      "id": 2,
      "name": "fhir-generic",
      "module": "codecs/fhir-generic/fhir-generic.wasm",
      "format": "codecs/fhir-generic/FORMAT.md",
      "canonical": false,
      "summary": "...",
      "sha256": "<64 lowercase hex characters>",
      "digests": {
        "sha384": "<96 lowercase hex characters>",
        "sha3-256": "<64 lowercase hex characters>"
      }
    }
  ]
}
```

### 2.1 Entry fields

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | `integer` | Yes | Strictly positive safe integer (`>= 1`) **excluding `120..127`**, unique across `codecs`. `0` is reserved for SHA-256 hash-addressed references, and `120..127` (`0x78..0x7F`) are reserved exclusively for future hash-addressed algorithms and MUST NOT be assigned in `registry.json`. |
| `name` | `string` | Yes | Non-empty lowercase slug, unique across `codecs`, matching `shc_info().name`. |
| `module` | `string` | Yes | Relative path to the compiled `.wasm` module. |
| `sha256` | `string` | Yes | **Mandatory** 64-character lowercase hexadecimal SHA-256 digest (`^[0-9a-f]{64}$`) of the exact `.wasm` module bytes. |
| `digests` | `object` | No | Optional multi-hash digest map keyed by lowercase algorithm name (e.g., `{ "sha384": "<96-hex>", "sha3-256": "<64-hex>" }`) alongside mandatory `"sha256"`. Hosts supporting additional algorithms SHOULD verify every pin present in `digests` in addition to `sha256` (zero-wire-byte hash agility for registered codecs). |
| `canonical` | `boolean` | No | Declares whether the codec satisfies the canonical codec rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true). When present, MUST agree with `shc_info().canonical`. |
| `format` | `string` | No | Relative path to the codec's wire-format documentation. |
| `summary` | `string` | Yes | Short description of the codec's scope and purpose. |

## 3. Identifier immutability & mandatory digest pins

- **Immutable binding:** A registered `id` ALWAYS names one exact `.wasm` module byte sequence. Any change to a codec's wire format, input model, FHIR mapping, or compiled module bytes receives a **new** `id` in production registries.
- **Mandatory pin check:** Before compiling or executing a registered codec, a host MUST compute `SHA-256(wasm_bytes)` and verify exact equality with the entry's `sha256` pin (`verifyModuleSha256` in [`src/registry.ts`](../src/registry.ts)). A missing, malformed, or mismatched `sha256` pin MUST cause the host to refuse the module.
- **Multi-hash pins (`digests`):** When an entry includes an optional `"digests"` object, hosts that implement any listed algorithm SHOULD compute and verify every supported pin in addition to `"sha256"`, refusing the module if any checked pin fails.

## 4. Admission criteria

Any codec that satisfies the universal [CODEC-ABI v0.2](codec-abi.md#61-rules-for-every-codec) rules (total, bounded, deterministic, bounded stack, sandbox-safe, output-conformant, and exporting valid `shc_info()`) MAY be admitted to the registry.

- `canonical` is a declared registry and `shc_info()` attribute, not a gate that excludes general-purpose baseline codecs.
- A codec admitted with `"canonical": true` MUST additionally satisfy the canonical rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true) (closed FHIR R4 derivative profiles mirrored in `model.d.ts` and `model.schema.json`, bit-for-bit idempotent round-trip `shc_encode(shc_decode(wire)) === wire`, verified `codec-derived` summaries where used, and an encoder that refuses rather than approximates).
- A codec admitted with `"canonical": false` (such as `raw-json`, id `1`, and `fhir-generic`, id `2`) MUST still satisfy all universal safety, determinism, and output rules; if it supports preserving original Bundle IDs, it MUST declare `"preserveOriginalIds": true` in `shc_info()`.

## 5. Resolving a hash-addressed codec

When a card body starts with a hash-addressed codec reference (`0x00 || sha256(32 B)` with `<hash-alg> = sha256`):

1. **Algorithm-qualified cache lookup:** Client caches MUST key verified hash-addressed codecs by `<hash-alg>:<lowercase-hex>` (for example, `sha256:<64-hex>`) — **never** by a bare `<hex>` string — so digests from different hash algorithms of equal length (such as `SHA-256` vs `SHA3-256` or `BLAKE3-256`) can never collide in local storage.
2. **Mirror fetch URL:** If not locally cached, the host MAY fetch the module from a configured mirror or repository at:
   ```text
   codecs/<hash-alg>/<lowercase-hex>.wasm
   ```
   For `codec_id == 0`, `<hash-alg>` is `sha256` (`codecs/sha256/<64-hex>.wasm`). Mirrors MAY serve the exact same `.wasm` module simultaneously under multiple `<hash-alg>` paths during hash transitions.
3. **Mandatory digest check:** Before compiling, auditing, or executing the fetched bytes, the host MUST compute the referenced hash algorithm over `fetched_bytes` (`SHA-256(fetched_bytes)` for `codec_id == 0`) and verify byte-for-byte equality with the digest from the card body. If the digest does not match, the host MUST refuse the module.
4. **Static audit & sandbox:** Once verified, the host runs the exact same static WASM audit and sandboxed Worker execution as for a registered codec ([`spec/codec-abi.md`](codec-abi.md#8-sandbox-execution--static-audit)).

### 5.1 Codec hash migration playbook

- **Why collision resistance matters:** A WebAssembly binary can embed arbitrary ignored payload bytes inside custom sections (section id `0`, such as name or producer sections). If a codec hash algorithm loses collision resistance, a chosen-prefix collision attacker could publish a benign audited codec alongside a malicious module sharing the exact same digest.
- **Zero-downtime migration off SHA-256:**
  1. **Registered codecs (0 wire bytes):** Add replacement algorithm digests (e.g., `"sha384"`, `"sha3-256"`, or `"blake3-256"`) to each entry's optional `"digests"` object in `registry.json`. Updated hosts immediately verify all supported pins alongside `"sha256"` without changing any card bytes.
  2. **Hash-addressed codecs (0 extra tag bytes):** Assign one of the 7 reserved 1-byte codepoints in `120..126` (`0x78..0x7E`, [`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)) for the replacement hash algorithm (`<codepoint> || <fixed_len_digest>`), or use the extensible escape `0x7F || hash_alg_id(1 B) || <fixed_len_digest>` if more than 7 dedicated slots are ever exhausted.
  3. **Dual-published mirrors and keyed caches:** Mirrors publish the identical `.wasm` module bytes at both `codecs/sha256/<64-hex>.wasm` and `codecs/<new-alg>/<hex>.wasm`. Because clients key caches by `<hash-alg>:<lowercase-hex>`, existing `0x00` cards and migrated cards resolve cleanly side by side until SHA-256 issuance is retired.

## 6. Current registry & shipped codecs

`raw-json` (registry id `1`, eternal zero-dependency UTF-8 JSON pass-through) and `fhir-generic` (registry id `2`, universal Tier-1 Pure-Spec baseline) are the two registered baseline codecs in [`registry.json`](../registry.json). All 14 specialty domain codecs (16 shipped codecs total) are hash-addressed directly by `0x00 || sha256(wasm)` without requiring central registry assignment.

The tables below are generated directly from [`registry.json`](../registry.json) and each codec's `codec.json` manifest by `bun run docs:gen`.

### 6.1 Registered baseline codecs

<!-- gen:registry -->
| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |
|---:|---|---|---|---|---:|---|---|
| `1` | `raw-json` | `false` | `codecs/raw-json/raw-json.wasm` | 9,339 | 3,960 | unbounded | `5b326ec35617fbc6ac86026b61f6deffbcf60ea0025777da24b48ea4c7198b83` |
| `2` | `fhir-generic` | `false` | `codecs/fhir-generic/fhir-generic.wasm` | 2,296,993 | 1,691,114 | unbounded | `61c602146bd721e3101d8922d3c10d5293d590dde09c35e2e31926512888069e` |
<!-- /gen -->

### 6.2 All shipped codecs (registered and hash-addressed)

<!-- gen:all-codecs -->
| Name | Addressing | Canonical | FHIR | Bundle type | Size (B) | Brotli (B) | Max memory | Samples |
|---|---|---|---|---|---:|---:|---|---:|
| `raw-json` | registered (id `1`) | `false` | `any` | `any` | 9,339 | 3,960 | unbounded | 1 |
| `fhir-generic` | registered (id `2`) | `false` | `any` | `any` | 2,296,993 | 1,691,114 | unbounded | 6 |
| `cycle-log` | hash-addressed | `true` | `4.0.1` | `collection` | 399,939 | 135,269 | 1,024 pages (64 MiB) | 20 |
| `ips-full` | hash-addressed | `false` | `4.0.1` | `document` | 7,986,887 | 7,283,070 | unbounded | 7 |
| `ecg-strip` | hash-addressed | `false` | `4.0.1` | `collection` | 2,348,581 | 1,709,910 | unbounded | 9 |
| `cgm-agp` | hash-addressed | `false` | `4.0.1` | `collection` | 2,360,182 | 1,713,266 | unbounded | 5 |
| `dental-chart` | hash-addressed | `true` | `4.0.1` | `collection` | 114,451 | 48,329 | 256 pages (16 MiB) | 4 |
| `pgx-cpic` | hash-addressed | `true` | `4.0.1` | `collection` | 126,139 | 49,731 | 256 pages (16 MiB) | 5 |
| `bp-smbp` | hash-addressed | `true` | `4.0.1` | `collection` | 150,537 | 53,892 | 512 pages (32 MiB) | 4 |
| `cied-implant` | hash-addressed | `true` | `4.0.1` | `collection` | 152,105 | 54,633 | 256 pages (16 MiB) | 4 |
| `adi-polst` | hash-addressed | `false` | `4.0.1` | `document` | 2,372,357 | 1,718,142 | unbounded | 5 |
| `insurance-card` | hash-addressed | `false` | `4.0.1` | `collection` | 2,372,570 | 1,718,491 | unbounded | 5 |
| `eye-exam` | hash-addressed | `true` | `4.0.1` | `collection` | 166,218 | 60,005 | 256 pages (16 MiB) | 6 |
| `oncology-mcode` | hash-addressed | `true` | `4.0.1` | `collection` | 193,465 | 66,414 | 256 pages (16 MiB) | 5 |
| `growth-chart` | hash-addressed | `true` | `4.0.1` | `collection` | 104,259 | 39,176 | 256 pages (16 MiB) | 4 |
| `genetic-pedigree` | hash-addressed | `true` | `4.0.1` | `collection` | 143,097 | 53,412 | 256 pages (16 MiB) | 4 |
<!-- /gen -->
