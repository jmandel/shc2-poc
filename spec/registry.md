# Codec Registry and Hash Addressing

Standing: Normative · Version 0.2

This specification defines how codecs are named, pinned, admitted to the registry, and resolved by readers. Reference implementation: [`src/registry.ts`](../src/registry.ts) and [`registry.json`](../registry.json).

## 1. Two ways to name a codec

Every card body begins with a codec reference ([`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)):

1. **Registered codec (`id >= 1`):** Named by a positive integer identifier assigned in `registry.json` (ids `1..127` take 1 byte in canonical ULEB128).
2. **Hash-addressed codec (`0x00 || sha256(32 B)`):** Named directly by the 32-byte SHA-256 digest of its WebAssembly module bytes. Anyone can deploy and use a hash-addressed codec without central registration.

## 2. `registry.json` schema

`registry.json` is a UTF-8 JSON object containing a required `codecs` array (and an optional `note` string):

```json
{
  "note": "...",
  "codecs": [
    {
      "id": 1,
      "name": "fhir-generic",
      "module": "codecs/fhir-generic/fhir-generic.wasm",
      "format": "codecs/fhir-generic/FORMAT.md",
      "canonical": false,
      "summary": "...",
      "sha256": "<64 lowercase hex characters>"
    }
  ]
}
```

### 2.1 Entry fields

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | `integer` | Yes | Strictly positive integer (`>= 1`), unique across `codecs`. `0` is reserved for hash-addressed references. |
| `name` | `string` | Yes | Non-empty lowercase slug, unique across `codecs`, matching `shc_info().name`. |
| `module` | `string` | Yes | Relative path to the compiled `.wasm` module. |
| `sha256` | `string` | Yes | **Mandatory** 64-character lowercase hexadecimal SHA-256 digest (`^[0-9a-f]{64}$`) of the exact `.wasm` module bytes. |
| `canonical` | `boolean` | No | Declares whether the codec satisfies the canonical codec rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true). When present, MUST agree with `shc_info().canonical`. |
| `format` | `string` | No | Relative path to the codec's wire-format documentation. |
| `summary` | `string` | Yes | Short description of the codec's scope and purpose. |

## 3. Identifier immutability & mandatory SHA-256 pins

- **Immutable binding:** A registered `id` ALWAYS names one exact `.wasm` module byte sequence. Any change to a codec's wire format, input model, FHIR mapping, or compiled module bytes receives a **new** `id` in production registries.
- **Mandatory pin check:** Before compiling or executing a registered codec, a host MUST compute `SHA-256(wasm_bytes)` and verify exact equality with the entry's `sha256` pin (`verifyModuleSha256` in [`src/registry.ts`](../src/registry.ts)). A missing, malformed, or mismatched `sha256` pin MUST cause the host to refuse the module.

## 4. Admission criteria (D4)

Any codec that satisfies the universal [CODEC-ABI v0.2](codec-abi.md#61-rules-for-every-codec) rules (total, bounded, deterministic, bounded stack, sandbox-safe, output-conformant, and exporting valid `shc_info()`) MAY be admitted to the registry.

- `canonical` is a declared registry and `shc_info()` attribute, not a gate that excludes general-purpose baseline codecs.
- A codec admitted with `"canonical": true` MUST additionally satisfy the canonical rules (closed input model, one encoding per dataset with verified round-trip, and an encoder that refuses rather than approximates).
- A codec admitted with `"canonical": false` (such as `fhir-generic`, id `1`) MUST still satisfy all universal safety, determinism, and output rules; if it supports preserving original Bundle IDs, it MUST declare `"preserveOriginalIds": true` in `shc_info()`.

## 5. Resolving a hash-addressed codec

When a card body starts with `0x00 || sha256(32 B)`:

1. The host checks its local cache or bundled registry for a module whose SHA-256 equals the 32-byte digest.
2. If not locally cached, the host MAY fetch the module from a configured mirror or repository — for example, `codecs/sha256/<64-hex>.wasm` on a known host — using any transport.
3. Before compiling, auditing, or executing the fetched bytes, the host MUST compute `SHA-256(fetched_bytes)` and verify byte-for-byte equality with the 32-byte digest from the card body. If the hash does not match, the host MUST refuse the module.
4. Once verified, the host runs the exact same static WASM audit and sandboxed Worker execution as for a registered codec ([`spec/codec-abi.md`](codec-abi.md#8-sandbox-execution--static-audit)).

## 6. Current registry & shipped codecs

`fhir-generic` (registry id `1`) is the sole registered baseline codec in [`registry.json`](../registry.json). All 14 canonical domain codecs — including `cycle-log` and 13 other clinical domains (15 total codecs) — are hash-addressed directly by `0x00 || sha256(wasm)` without requiring central registry assignment.

The tables below are generated directly from [`registry.json`](../registry.json) and each codec's `codec.json` manifest by `bun run docs:gen`.

### 6.1 Registered baseline codec

<!-- gen:registry -->
| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |
|---:|---|---|---|---|---:|---|---|
| `1` | `fhir-generic` | `false` | `codecs/fhir-generic/fhir-generic.wasm` | 168,394 | 52,477 | 512 pages (32 MiB) | `941777cb64b6401194c7d19a82ab3d45fbc2457df594af0a8b6a83a064c42afe` |
<!-- /gen -->

### 6.2 All shipped codecs (registered and hash-addressed)

<!-- gen:all-codecs -->
| Name | Addressing | Canonical | FHIR | Bundle type | Size (B) | Brotli (B) | Max memory | Samples |
|---|---|---|---|---|---:|---:|---|---:|
| `fhir-generic` | registered (id `1`) | `false` | `any` | `any` | 168,394 | 52,477 | 512 pages (32 MiB) | 6 |
| `cycle-log` | hash-addressed | `true` | `4.0.1` | `collection` | 385,371 | 119,994 | 1,024 pages (64 MiB) | 20 |
| `ips-full` | hash-addressed | `true` | `4.0.1` | `document` | 6,996,932 | 6,790,455 | 512 pages (32 MiB) | 5 |
| `ecg-strip` | hash-addressed | `true` | `4.0.1` | `collection` | 59,200 | 26,195 | 256 pages (16 MiB) | 8 |
| `cgm-agp` | hash-addressed | `true` | `4.0.1` | `collection` | 66,682 | 29,056 | 512 pages (32 MiB) | 5 |
| `dental-chart` | hash-addressed | `true` | `4.0.1` | `collection` | 59,456 | 27,987 | 256 pages (16 MiB) | 4 |
| `pgx-cpic` | hash-addressed | `true` | `4.0.1` | `collection` | 76,724 | 32,063 | 256 pages (16 MiB) | 5 |
| `bp-smbp` | hash-addressed | `true` | `4.0.1` | `collection` | 79,997 | 32,714 | 512 pages (32 MiB) | 4 |
| `cied-implant` | hash-addressed | `true` | `4.0.1` | `collection` | 88,222 | 35,701 | 256 pages (16 MiB) | 4 |
| `adi-polst` | hash-addressed | `true` | `4.0.1` | `document` | 85,829 | 34,545 | 256 pages (16 MiB) | 4 |
| `insurance-card` | hash-addressed | `true` | `4.0.1` | `collection` | 77,560 | 32,339 | 256 pages (16 MiB) | 4 |
| `eye-exam` | hash-addressed | `true` | `4.0.1` | `collection` | 109,847 | 41,593 | 256 pages (16 MiB) | 5 |
| `oncology-mcode` | hash-addressed | `true` | `4.0.1` | `collection` | 96,552 | 38,907 | 256 pages (16 MiB) | 4 |
| `growth-chart` | hash-addressed | `true` | `4.0.1` | `collection` | 64,439 | 27,306 | 256 pages (16 MiB) | 4 |
| `genetic-pedigree` | hash-addressed | `true` | `4.0.1` | `collection` | 79,664 | 33,503 | 256 pages (16 MiB) | 4 |
<!-- /gen -->
