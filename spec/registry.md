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
      "format": "spec/merkle-v1/SPEC.md",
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
- A codec admitted with `"canonical": true` MUST additionally satisfy the canonical rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true) (closed FHIR R4 derivative profiles mirrored in `model.d.ts` and `model.schema.json`, bit-for-bit idempotent round-trip `shc_encode(shc_decode(wire)) === wire`, verified `codec-derived` summaries where used, and an encoder that refuses rather than approximates).
- A codec admitted with `"canonical": false` (such as built-in `raw`, id `1`, and `fhir-generic`, id `2`) MUST still satisfy all universal safety and determinism rules; WASM codecs that support preserving original Bundle IDs MUST declare `"preserveOriginalIds": true` in `shc_info()`.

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

`raw` (registry id `1`, built-in zero-WASM raw-bytes identity supporting arbitrary binary artifacts or conventional UTF-8 FHIR JSON) and `shc2-merkle` (registry id `3`, unified `~212 KiB` Brotli open-spec lossless decoder WASM parameterized by permissionless SHA-256-addressed pure-data `MKV1` knowledge packs) are the two active registered codecs in [`registry.json`](../registry.json). Legacy per-domain WASM binaries (including retired `fhir-generic` id `2`) are superseded by pure-data `MKV1` manifests published statically at `<iss>/.well-known/shc2-packs/<sha256>.bin` and `/packs/<sha256>.bin`.

The tables below are generated directly from [`registry.json`](../registry.json) and [`measurements/merkle-v1.json`](../measurements/merkle-v1.json) by `bun run docs:gen`.

### 6.1 Registered baseline codecs

<!-- gen:registry -->
| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |
|---:|---|---|---|---|---:|---|---|
| `1` | `raw` | `false` | built-in (no WASM) | 0 | 0 | 0 B (built-in) | — |
| `3` | `shc2-merkle` | `false` | `web/generated/wasm/shc2-merkle-decode.wasm` | 726,060 | 216,757 | unbounded | `7f78b503b5e923c4480bc60e9be1a2eff08d1355e70093734b048778db24e1c8` |
<!-- /gen -->

### 6.2 Shipped Merkle v1 domain manifests (`MKV1` pure-data overlays)

<!-- gen:all-codecs -->
| Alias | Domain | Manifest Key | Overlay `.br` (KB) | Median `A4(32B)` | `A4(32)/fg-v3` | Manifest SHA-256 |
|---:|---|---|---:|---:|---:|---|
| `1` | `ips-full` | `ips` | 25.42 | 765.5 B | 0.46× | `cf29f304c7fa90d8993103662e0bfb5395b95a95fa6bd58eb4cd8c087dcb98b5` |
| `2` | `ips-eu` | `ips_eu` | 2.86 | 1,480 B (EU) | -5 B vs `ips` | `0b3a4732b11b25bad7b42eb4d8baaf23dc408ede8e35c1547162accb0f433180` |
| `3` | `dental-chart` | `dental-chart` | 8.04 | 429.5 B | 0.28× | `d1ab240cf98173758cd5af7fb2a019011a0f00b5248303620fc1040e2477f0e2` |
| `4` | `cycle-log` | `cycle-log` | 9.20 | 876 B | 0.46× | `f394dd8597b49a6d919fec8f101c51c6a3273bbcaf07bb07d0ea95ea32c07636` |
| `5` | `ecg-strip` | `ecg-strip` | 3.91 | 1,868 B | 0.92× | `ac5c41cdb2da122b0ef57b27d04d6dff21ad4426d20e53d159a837a606ac593e` |
| `6` | `cgm-agp` | `cgm-agp` | 3.62 | 1,692 B | 0.84× | `cab215b3d5d8a4fa50365f0b2e7c89e3996722a4228666252a6c1a9ec0e27d2e` |
| `7` | `pgx-cpic` | `pgx-cpic` | 20.78 | 261 B | 0.14× | `86cdb131ecdf120af67e4fb7d4caf1b8d0818fbd5667c319641bea3ef56a84c4` |
| `8` | `bp-smbp` | `bp-smbp` | 5.47 | 718 B | 0.58× | `8645e726ed925e61367be4583219efa02be9fd5a31314d5e222c1cd87daba2e9` |
| `9` | `cied-implant` | `cied-implant` | 6.61 | 737 B | 0.51× | `7f80ed5cc926b59e0ad5993868f604883bcba67885ed79e19f6f8150fb19da8f` |
| `10` | `adi-polst` | `adi-polst` | 6.38 | 690 B | 0.66× | `2d07e5406d82fe0730f494dcfb1b5ffec4d604b5f2b59cffa81820aab6ba33c8` |
| `11` | `insurance-card` | `insurance-card` | 6.59 | 589 B | 0.61× | `c49a1f72817b6a4ea6bf119fe95580f71012b1fc13418bb3ed1f84a2aeb19d93` |
| `12` | `eye-exam` | `eye-exam` | 7.52 | 527 B | 0.58× | `bbab9bbaaf89f7869de66c6c9251453b0ad8d38b643bfd1600aaa58f539e66c3` |
| `13` | `oncology-mcode` | `oncology-mcode` | 9.03 | 782 B | 0.56× | `d2ac2557434ec5a21dbe4130952ebf48d12ce001573565bc918b7d7609442bd7` |
| `14` | `growth-chart` | `growth-chart` | 4.11 | 435 B | 0.60× | `7451978d680151de8f31481e94f5dcf52f8eee7733149b885966c885b0a29a0c` |
| `15` | `genetic-pedigree` | `genetic-pedigree` | 7.36 | 1,152.5 B | 0.89× | `c1b1bca8828aa39ce8530dba72bb291882e9364ea6e07731b6fe72b082a1a6c7` |
<!-- /gen -->
