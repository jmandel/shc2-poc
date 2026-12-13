# Codec Registry and Hash Addressing

Standing: Normative

This specification defines how codecs are named, pinned, admitted to the registry, and resolved by readers. Reference implementation: [`src/registry.ts`](../src/registry.ts) and [`registry.json`](../registry.json).

The pilot reuses id 2 across experimental FHIR revisions. Pin the release as a unit. The immutability rules below apply from first public release.

## 1. Two ways to name a codec

Every card body begins with a codec reference ([`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)):

1. **Registered codec (`id` in `1..119` or `id >= 128`):** Named by a positive integer identifier assigned in `registry.json` (ids `1..119` take 1 byte in canonical ULEB128; ids `>= 128` take 2 or more bytes). Codepoints `120..127` (`0x78..0x7F`) are **reserved exclusively for future hash-addressed codec algorithms** ([`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)) and MUST NOT be assigned in `registry.json`.
2. **Hash-addressed codec (`0x00 || sha256(32 B)`):** Named directly by the 32-byte SHA-256 digest of its WebAssembly module bytes. Anyone can deploy and use a hash-addressed codec without central registration.

## 2. `registry.json` schema

`registry.json` is a UTF-8 JSON object containing a required `codecs` array (and an optional `note` string):

The [current file](../registry.json) also includes a `merkle` block with the encoder and decoder pins, the Base hash (`a0Baseline`), and the specialty manifest list. The application derives a [release document](../src/pack-catalog.ts) from these pins. It contains `decoder`, `base`, and a `packs` array of records with `name`, `hash`, and an optional `variantOf` naming the default Pack. Names identify local installation choices. Only a full specialty digest or implicit Base occurs inside SH2.

The release identifier is SHA-256 of the exact UTF-8 release document including its trailing newline. A reader obtains this identifier through its own distribution channel. It MUST verify all referenced digests. A variant installation includes the default. Installation of the default alone makes no promise about variants. Issuers should choose the default unless they know the intended readers installed a particular variant.

### 2.1 Entry fields

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | `integer` | Yes | Strictly positive safe integer (`>= 1`) **excluding `120..127`**, unique across `codecs`. `0` is reserved for SHA-256 hash-addressed references, and `120..127` (`0x78..0x7F`) are reserved exclusively for future hash-addressed algorithms and MUST NOT be assigned in `registry.json`. |
| `name` | `string` | Yes | Non-empty lowercase slug, unique across `codecs`. |
| `module` | `string` | For WASM | Relative path to the compiled `.wasm` module. |
| `sha256` | `string` | For WASM | **Mandatory** 64-character lowercase hexadecimal SHA-256 digest (`^[0-9a-f]{64}$`) of the exact `.wasm` module bytes. |
| `digests` | `object` | No | Optional multi-hash digest map keyed by lowercase algorithm name (e.g., `{ "sha384": "<96-hex>", "sha3-256": "<64-hex>" }`) alongside mandatory `"sha256"`. Hosts supporting additional algorithms SHOULD verify every pin present in `digests` in addition to `sha256` (zero-wire-byte hash agility for registered codecs). |
| `canonical` | `boolean` | No | Declares whether the codec satisfies the canonical codec rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true). For modules exporting `shc_info()`, this MUST agree with its canonical flag. |
| `format` | `string` | No | Relative path to the codec's wire-format documentation. |
| `summary` | `string` | Yes | Short description of the codec's scope and purpose. |

## 3. Identifier immutability & mandatory digest pins

- **Immutable binding:** From public launch, a registered WASM codec ID names one exact module byte sequence. Any change to a codec's wire format, input model, FHIR mapping, or compiled module bytes receives a **new** `id` in production registries.
- **Mandatory pin check:** Before compiling or executing a registered WASM codec, a host MUST compute `SHA-256(wasm_bytes)` and verify exact equality with the entry's `sha256` pin (`verifyModuleSha256` in [`src/registry.ts`](../src/registry.ts)). A missing, malformed, or mismatched `sha256` pin MUST cause the host to refuse the module.
- **Multi-hash pins (`digests`):** When an entry includes an optional `"digests"` object, hosts that implement any listed algorithm SHOULD compute and verify every supported pin in addition to `"sha256"`, refusing the module if any checked pin fails.

## 4. Admission criteria

A codec eligible for admission MUST satisfy the [common codec rules](codec-abi.md#61-rules-for-every-codec) and its own published interface. The optional standalone CODEC-ABI v0.2 uses `shc_info()`. The FHIR engine and built-in raw codec have separate interfaces.

- Declare `canonical` in the registry and mirror the value in `shc_info()` when that function is part of the ABI.
- A codec admitted with `"canonical": true` MUST additionally satisfy the canonical rules in [`spec/codec-abi.md`](codec-abi.md#62-additional-rules-for-canonical-codecs-canonical-true) (published closed FHIR R4 derivative profiles, bit-for-bit idempotent round-trip `shc_encode(shc_decode(wire)) === wire`, verified `codec-derived` summaries where used, and an encoder that refuses rather than approximates).
- A codec admitted with `"canonical": false` (such as built-in `raw`, id `1`, and unified `fhir`, id `2`) MUST still satisfy all universal safety and determinism rules; lossless codecs that preserve original Bundle IDs do not require `resource:N` rewriting.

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

### 5.1 Possible migration, informative

A registered module could carry additional digest pins in its registry entry today. Changing the hash algorithm used in a card reference would require a new wire assignment. The codepoints `120..127` remain reserved and readers must refuse them. This choice concerns executable module references only. SH2 manifest references use the separate [frame rules](fhir-codec/SPEC.md#4-card-format).

## 6. Current registry & Merkle v1 manifests

The registry pins `raw` (id `1`) and the single `fhir` codec (id `2`). Each of the nine card types has one default Pack. Readers may add European IPS to the standard IPS installation. Generic FHIR uses Base. Pack objects are published at `/.well-known/shc2-packs/<sha256>.bin` and `/packs/<sha256>.bin`.

The tables below are generated directly from [`registry.json`](../registry.json) and [`measurements/proposal-bench/candidate-samples.json`](../measurements/proposal-bench/candidate-samples.json) by `bun run docs:gen`.

### 6.1 Registered baseline codecs

<!-- gen:registry -->
| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |
|---:|---|---|---|---|---:|---|---|
| `1` | `raw` | `false` | built-in (no WASM) | 0 | 0 | 0 B (built-in) | — |
| `2` | `fhir` | `false` | `web/generated/wasm/shc2-merkle-decode.wasm` | 885,455 | 278,737 | unbounded | `a48bd04a13cba9858606042a6ef52a48a9f8c83601223bf89734959f83d4e014` |
<!-- /gen -->

### 6.2 Shipped Merkle v1 domain manifests (`MKV1` pure-data overlays)

<!-- gen:all-codecs -->
| Domain | Manifest Key | Overlay `.br` (KB) | Median card | Median Base | Manifest SHA-256 |
|---|---|---:|---:|---:|---|
| `bp-smbp` | `bp-smbp` | 5.46 | 620 B | 966 B | `8c0f37ccb285ce8ba7c54bed19d2fd0c5a3327d77cd3ca47d4f191c257ab2780` |
| `cgm-agp` | `cgm-agp` | 3.37 | 1,390 B | 1,426 B | `bc04cb0e36bf6ad29e7685adb3677f3fd699d86af061df92ae73169e562c842c` |
| `cycle-log` | `cycle-log` | 9.09 | 791 B | 1,301 B | `4c2bbf8ce98b64433490366443cddeb805302f7722ba4cccf32ff86c526e528d` |
| `dental-chart` | `dental-chart` | 8.29 | 376 B | 1,829.5 B | `5594e34972852adf2b6c0cd0a0493808e602a1d30313105347b11816ff73c420` |
| `ecg-strip` | `ecg-strip` | 3.73 | 1,714 B | 1,919 B | `6a4748c238260538361fb07ad30a7af75b4b6ea5514a94c376f5e98e5a2fce8d` |
| `eye-exam` | `eye-exam` | 7.26 | 426 B | 739.5 B | `62845ea46289b85fd4c5c2f666ef98a5f5bc006b25931190f15476c1a9f89cab` |
| `growth-chart` | `growth-chart` | 3.98 | 385.5 B | 563.5 B | `45ae9ab65cc784c0b0803f82401825ee28f92068133044e55c03b775d3a1a779` |
| `insurance-card` | `insurance-card` | 6.66 | 456 B | 881 B | `ed37c5b7600d7f45d45e2b35d7817f71a9ba6eb33ed1c3d77d512abfb5490493` |
| `ips-full` | `ips` | 9.69 | 666.5 B | 1,449 B | `a0c8725c9c81b97163afcbc25c7d4b256d71c35513e633bc65108f147d4f50a6` |
| `ips-eu` | `ips_eu` | 2.55 | 1,321 B | 2,585 B | `416d1a70bcc5ffae4914091475f7533a4caf67a89ef03488396531ef08402e4c` |
<!-- /gen -->
