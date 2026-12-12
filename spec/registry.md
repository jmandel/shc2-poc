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

- **Immutable binding:** A registered `id` ALWAYS names one exact `.wasm` module byte sequence. Any change to a codec's wire format, input model, FHIR mapping, or compiled module bytes receives a **new** `id` in production registries.
- **Mandatory pin check:** Before compiling or executing a registered WASM codec, a host MUST compute `SHA-256(wasm_bytes)` and verify exact equality with the entry's `sha256` pin (`verifyModuleSha256` in [`src/registry.ts`](../src/registry.ts)). A missing, malformed, or mismatched `sha256` pin MUST cause the host to refuse the module.
- **Multi-hash pins (`digests`):** When an entry includes an optional `"digests"` object, hosts that implement any listed algorithm SHOULD compute and verify every supported pin in addition to `"sha256"`, refusing the module if any checked pin fails.

## 4. Admission criteria

Any codec that satisfies the universal [CODEC-ABI v0.2](codec-abi.md#61-rules-for-every-codec) rules (total, bounded, deterministic, bounded stack, sandbox-safe, output-conformant, and exporting valid `shc_info()`) MAY be admitted to the registry.

- `canonical` is a declared registry and `shc_info()` attribute, not a gate that excludes general-purpose baseline codecs.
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

### 5.1 Codec hash migration playbook

- **Why collision resistance matters:** A WebAssembly binary can embed arbitrary ignored payload bytes inside custom sections (section id `0`, such as name or producer sections). If a codec hash algorithm loses collision resistance, a chosen-prefix collision attacker could publish a benign audited codec alongside a malicious module sharing the exact same digest.
- **Zero-downtime migration off SHA-256:**
  1. **Registered codecs (0 wire bytes):** Add replacement algorithm digests (e.g., `"sha384"`, `"sha3-256"`, or `"blake3-256"`) to each entry's optional `"digests"` object in `registry.json`. Updated hosts immediately verify all supported pins alongside `"sha256"` without changing any card bytes.
  2. **Hash-addressed codecs (0 extra tag bytes):** Assign one of the 7 reserved 1-byte codepoints in `120..126` (`0x78..0x7E`, [`spec/card.md`](card.md#3-card-body-codec_ref--codec_input)) for the replacement hash algorithm (`<codepoint> || <fixed_len_digest>`), or use the extensible escape `0x7F || hash_alg_id(1 B) || <fixed_len_digest>` if more than 7 dedicated slots are ever exhausted.
  3. **Dual-published mirrors and keyed caches:** Mirrors publish the identical `.wasm` module bytes at both `codecs/sha256/<64-hex>.wasm` and `codecs/<new-alg>/<hex>.wasm`. Because clients key caches by `<hash-alg>:<lowercase-hex>`, existing `0x00` cards and migrated cards resolve cleanly side by side until SHA-256 issuance is retired.

## 6. Current registry & Merkle v1 manifests

The registry pins `raw` (id `1`) and the single `fhir` codec (id `2`). Each of the nine card types has one default Pack. Readers may add European IPS to the standard IPS installation. Generic FHIR uses Base. Pack objects are published at `/.well-known/shc2-packs/<sha256>.bin` and `/packs/<sha256>.bin`.

The tables below are generated directly from [`registry.json`](../registry.json) and [`measurements/proposal-bench/candidate-samples.json`](../measurements/proposal-bench/candidate-samples.json) by `bun run docs:gen`.

### 6.1 Registered baseline codecs

<!-- gen:registry -->
| ID | Name | Canonical | Module | Size (B) | Brotli (B) | Max memory | SHA-256 |
|---:|---|---|---|---|---:|---|---|
| `1` | `raw` | `false` | built-in (no WASM) | 0 | 0 | 0 B (built-in) | — |
| `2` | `fhir` | `false` | `web/generated/wasm/shc2-merkle-decode.wasm` | 884,467 | 278,569 | unbounded | `8a2152e1c78f65a09664529d7163224cd36fb4ca85837d2068c810ae1fc3bf7a` |
<!-- /gen -->

### 6.2 Shipped Merkle v1 domain manifests (`MKV1` pure-data overlays)

<!-- gen:all-codecs -->
| Domain | Manifest Key | Overlay `.br` (KB) | Median card | Median Base | Manifest SHA-256 |
|---|---|---:|---:|---:|---|
| `bp-smbp` | `bp-smbp` | 5.50 | 635 B | 1,002 B | `46b4ff334ddbb629af3dc4a2a3c016222627c5eb32df0ac5bf9715c3365e5e15` |
| `cgm-agp` | `cgm-agp` | 3.45 | 1,398 B | 1,436 B | `fc1ce4f7f712cde62ed090983d8e6d2a297d74d58f0f12c8aca565e06ceaad52` |
| `cycle-log` | `cycle-log` | 9.09 | 791 B | 1,301 B | `4c2bbf8ce98b64433490366443cddeb805302f7722ba4cccf32ff86c526e528d` |
| `dental-chart` | `dental-chart` | 8.34 | 386 B | 1,887 B | `5a3ad538e83f5062ffd05475527be8f4aa42c0d0bfa8b8ae7e808ac599af4b87` |
| `ecg-strip` | `ecg-strip` | 3.75 | 1,713 B | 1,926 B | `7e497b363441086d89f89ff1e87ef6b1b65514e83b759d193108988b71b878c1` |
| `eye-exam` | `eye-exam` | 7.32 | 428.5 B | 775.5 B | `5ff6dfb3a57e4999b19ada725a530d262f277124d4f22d330582eb8dc4b1464d` |
| `growth-chart` | `growth-chart` | 4.02 | 414.5 B | 607.5 B | `388df0cbfd05974c8c9e3b8806e8eedd27ce924f7e57d8c99129f11985c87e9b` |
| `insurance-card` | `insurance-card` | 6.69 | 456 B | 887 B | `b7897984574d37d525af9bd27c25c1ef2c09958f5ab6a6b642cbcbc09d07c3d0` |
| `ips-full` | `ips` | 9.77 | 668.5 B | 1,487.5 B | `0d43f990fbc0ed589d5c18cef72d52043e5354adbc5d3ec5b05c7d2ae0c13844` |
| `ips-eu` | `ips_eu` | 2.55 | 1,326 B | 2,701 B | `6eae3ffd934d8508e6a4aaddd74997d1f2916d2b95c29cb3708959d7c40f0d0b` |
<!-- /gen -->
