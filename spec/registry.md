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
      "name": "raw",
      "builtin": true,
      "format": "codecs/raw/FORMAT.md",
      "canonical": false,
      "summary": "...",
      "sha256": "<64 lowercase hex characters>"
    },
    {
      "id": 3,
      "name": "shc2-merkle",
      "module": "web/generated/wasm/shc2-merkle-decode.wasm",
      "format": "spec/fhir-codec/SPEC.md",
      "canonical": false,
      "summary": "Unified domain-agnostic Merkle v1 lossless FHIR codec (SH2 / MKV1).",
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
- A codec admitted with `"canonical": true` MUST additionally satisfy the canonical rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true) (published closed FHIR R4 derivative profiles, bit-for-bit idempotent round-trip `shc_encode(shc_decode(wire)) === wire`, verified `codec-derived` summaries where used, and an encoder that refuses rather than approximates).
- A codec admitted with `"canonical": false` (such as built-in `raw`, id `1`, and unified `fhir`, id `3`) MUST still satisfy all universal safety and determinism rules; lossless codecs that preserve original Bundle IDs do not require `resource:N` rewriting.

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

## 6. Current registry & Merkle v1 manifests

`raw` (registry id `1`, built-in zero-WASM raw-bytes identity supporting arbitrary binary artifacts or conventional UTF-8 FHIR JSON) and `fhir` (registry id `3`, unified `~226 KiB` Brotli single-coder Dremel + PPMD lossless decoder WASM parameterized by permissionless SHA-256-addressed pure-data `MKV1` knowledge packs) are the two active registered codecs in [`registry.json`](../registry.json). Legacy per-domain WASM binaries (including retired `fhir-generic` id `2`) are superseded by pure-data `MKV1` manifests published statically at `<iss>/.well-known/shc2-packs/<sha256>.bin` and `/packs/<sha256>.bin`.

The tables below are generated directly from [`registry.json`](../registry.json) and [`measurements/merkle-v1.json`](../measurements/merkle-v1.json) by `bun run docs:gen`.

### 6.1 Registered baseline codecs

<!-- gen:registry -->
| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |
|---:|---|---|---|---|---:|---|---|
| `1` | `raw` | `false` | built-in (no WASM) | 0 | 0 | 0 B (built-in) | — |
| `2` | `fhir` | `false` | `web/generated/wasm/shc2-merkle-decode.wasm` | 899,051 | 280,174 | unbounded | `4b267f29e430b7424adf89508574e7d04151543c21c37b8d285b6c825ac87d34` |
<!-- /gen -->

### 6.2 Shipped Merkle v1 domain manifests (`MKV1` pure-data overlays)

<!-- gen:all-codecs -->
| Alias | Domain | Manifest Key | Overlay `.br` (KB) | Median `A4(32B)` | `A4(32)/fg-v3` | Manifest SHA-256 |
|---:|---|---|---:|---:|---:|---|
| `1` | `ips-full` | `ips` | 26.23 | 677.5 B | 0.41× | `e0750a8b582599bc5bcbc5fbf77512b358fd8ca0c437f19192f5967cde488051` |
| `2` | `ips-eu` | `ips_eu` | 2.84 | 1,369 B (EU) | -6 B vs `ips` | `c59df4b2ff54647b2d639f8d04b9b7460af7ab24492f63704da1ad56fe95b2a7` |
| `3` | `dental-chart` | `dental-chart` | 8.42 | 385 B | 0.25× | `bb0e8fbe11723d3d40a3d19e271f1bd592c2b23c2eb7c17988439e54e99fa2b1` |
| `4` | `cycle-log` | `cycle-log` | 9.33 | 917.5 B | 0.48× | `e73e7f0f1b46c4098ced3c078a87f6a70c9fe2b45538a03702b0a6a76a7e4f9c` |
| `5` | `ecg-strip` | `ecg-strip` | 4.05 | 1,840 B | 0.91× | `84888ce574f5ef42ad3a6ee49097ada77f9a62001dc4885897e7d539c0cb8465` |
| `6` | `cgm-agp` | `cgm-agp` | 3.75 | 1,616 B | 0.80× | `217159f205d0f836b435bd5445bd6b5cb2e980acc7a2d81004979bf267bb76f0` |
| `7` | `pgx-cpic` | `pgx-cpic` | 20.94 | 250 B | 0.13× | `91d0072a58f317eec8c70552dc153a514e3c7a20a31afa64a323e8e6f3a3be04` |
| `8` | `bp-smbp` | `bp-smbp` | 5.78 | 653.5 B | 0.53× | `b9979f2df64f2be335c28e53a335a54b590c6bb033b75490f0c8d148bd13123a` |
| `9` | `cied-implant` | `cied-implant` | 6.97 | 637.5 B | 0.44× | `379e3cc0bb4d588df1ff9b8fa266773c1450ee8bbf38fa103e1ce68d72404da6` |
| `10` | `adi-polst` | `adi-polst` | 6.93 | 659 B | 0.63× | `3e889c6199d1ece69afc3c74a666e735ff618e5faf5c1bb3cfb22c190d712315` |
| `11` | `insurance-card` | `insurance-card` | 7.23 | 487 B | 0.50× | `8c34a20a47af111c5cb3205a6f3bfd5451f5db7cbae1fd0fbd0f0639adbbaf9d` |
| `12` | `eye-exam` | `eye-exam` | 7.94 | 446.5 B | 0.49× | `f99f035d188fe1d4f03a3e2a4353391c1477e5ed73070a32d569376e98c40e2e` |
| `13` | `oncology-mcode` | `oncology-mcode` | 9.66 | 660 B | 0.47× | `ef5deeabb370adf6f6c45202f3d9901c00d71efa5dc7aaac67daa5631d9e308a` |
| `14` | `growth-chart` | `growth-chart` | 4.29 | 383.5 B | 0.53× | `0aca643ebfa93bc0c536060edbefb3657200f130b1338e1807b6cea617b99559` |
| `15` | `genetic-pedigree` | `genetic-pedigree` | 7.76 | 751 B | 0.58× | `08031f252425cdf268844249d35891ea8b52f3e3a64d86ca96671e4077c0bd0c` |
<!-- /gen -->
