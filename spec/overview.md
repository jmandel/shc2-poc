# SMART Health Cards vNext — Specification Overview

Standing: Normative

This document defines the roles, canonical structure names, conformance rules, versioning, and glossary shared across the SMART Health Cards vNext (`shc2`) protocol specifications.

## 1. Conformance language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in all documents under `spec/` are to be interpreted as described in BCP 14 (RFC 2119 and RFC 8174) when, and only when, they appear in all capitals.

## 2. Mental model: Codec vs. Pack vs. Domain

Three distinct layers govern how FHIR records are compressed and decoded:

| Concept | What it is | Examples | Executable code? |
|---|---|---|---|
| **Codec** | The wire decoder identified by `codec_ref` in the card header (2 total in [`registry.json`](../registry.json)). | `raw` (`id: 1`, built-in), `shc2-merkle` (`id: 3`, fixed `~226 KiB` Brotli WASM) | Fixed engine only (zero per-card code) |
| **Pack (`MKV1`)** | Content-addressed pure static data (`manifest`, `schema`, versioned atomic `vocab`s, `prior`, `table`, `view`, `text_model`) fetched by SHA-256 to tune `shc2-merkle`. | `ips-full-v1`, `cycle-log-v1`, `shc2-a0-baseline-v1` | **No** (100% pure static data) |
| **Domain** | A clinical use case combining HL7 FHIR profiles, sample records, optional sender-side thinning (`budget.ts`), and an `MKV1` domain pack. | `ips-full`, `cgm-agp`, `ecg-strip`, `adi-polst`, `dental-chart` | Optional issuer-side prep only |

## 3. Roles

| Role | Responsibility |
|---|---|
| **Issuer** | Prepares clinical data (optionally applying `prepare()` and domain thinning upstream of lossless encode), creates and authenticates cards for a subject (by publishing signed hash-list buckets, signing cards directly, or hosting encrypted linked records), publishes its public keys at `/.well-known/jwks.json`, and MAY host content-addressed `MKV1` knowledge packs at `<iss>/.well-known/shc2-packs/<sha256>.bin`. |
| **Sending app** | Packs clinical or personal health data into a card (using the unified `shc2-merkle` encoder with a domain manifest, or built-in `raw`), encodes the card as QR text or link text, and presents or shares it. |
| **Reader** | Accepts QR text or link text, validates integrity and authentication before decoding, resolves any referenced `MKV1` pure-data pack objects by verified SHA-256, runs the fixed lossless `shc2-merkle` decoder (`id: 3`, `~226 KiB` Brotli, zero per-card executable code) or built-in `raw` (`id: 1`) under host policy limits, resolves any linked records, and displays the decoded FHIR Bundle with accurate trust labels. |
| **Pack author** | Publishes permissionless, content-addressed pure-data `MKV1` knowledge objects (`manifest`, `schema`, versioned atomic per-CodeSystem `vocab`s, `prior`, `table`, `view`, `text_model`) conforming to [`spec/merkle-v1/SPEC.md`](merkle-v1/SPEC.md) and [`spec/merkle-v1/EXTENDING.md`](merkle-v1/EXTENDING.md) without writing or distributing any executable WebAssembly code. |
| **Registry** | Maintains [`registry.json`](../registry.json), mapping immutable positive integer codec identifiers (`1` = built-in `raw`, `3` = unified `shc2-merkle`) to SHA-256-pinned runtime definitions and documenting published Merkle v1 domain manifests. |

## 4. Canonical structure names

Specifications, implementations, and user interfaces use one name for each protocol artifact:

```text
QR text or link text                                         (spec/transport.md)
  │  digits → bytes  or  base64url → bytes
  ▼
Card
  ├─ optional Authentication wrapper (0x80 0x00 || tag …)    (spec/card.md, spec/auth.md)
  ├─ Card body: Codec reference || Codec input               (spec/card.md)
  └─ Check: 2-byte SHA-256 prefix                            (spec/card.md)
  │  id=3 (shc2-merkle): resolve SHA-256 MKV1 pack objects   (spec/merkle-v1/SPEC.md)
  │  and run fixed lossless shc2-merkle-decode.wasm;
  │  id=1 (raw): pass bytes verbatim with zero WASM          (spec/registry.md)
  ▼
Card contents: FHIR Bundle and/or Embedded link              (spec/codec-abi.md, spec/merkle-v1/SPEC.md)
  │  optional link resolution (direct GET or manifest POST)  (spec/linked-records.md)
  ▼
Linked record (bound signed card, hash-listed card, or FHIR) (spec/linked-records.md, spec/reader.md)
```

- **QR text**: `shc2:/<digits>` or `https://<host>/<path>#shc2:/<digits>`, carried in a QR symbol.
- **Link text**: `[<viewer-url>]shc2:/b/<base64url>`, for copying, pasting, or messaging (not for QR symbols).
- **Card**: The raw byte sequence transported by QR text, link text, or an `application/shc2` file. Every card ends with a 2-byte **check**.
- **Card body**: `codec_ref || codec_input` (without the trailing 2-byte check and without any outer authentication wrapper). Signatures, hash-list digests, and linked-record bindings all operate on the exact card body.
- **Codec reference**: A canonical unsigned LEB128 registered codec identifier (`id = 1` built-in `raw`, `id = 3` unified `shc2-merkle`), or `0x00` followed by a 32-byte SHA-256 digest for legacy/custom hash-addressed WASM codecs.
- **Check**: The first 2 bytes of `SHA-256` over all preceding bytes of the card, guarding against truncation or accidental corruption.
- **Authentication wrapper**: Optional outer framing introduced by the non-canonical LEB128 sentinel `0x80 0x00` followed by a 1-byte wrapper kind tag (`0x01` hash-listed card, `0x02` signed card).
- **Merkle v1 decoder (`shc2-merkle`)**: The single fixed, domain-agnostic, zero-import lossless WebAssembly decoder (`shc2-merkle-decode.wasm`, `~226 KiB` Brotli, registered `id: 3`) that decodes any `SH2` card payload using only SHA-256-verified pure-data `MKV1` objects.
- **Knowledge pack (`MKV1`)**: Immutable, content-addressed pure-data binary objects (`manifest`, `schema`, `vocab`, `prior`, `table`, `view`, `text_model`) addressed by `SHA-256(bytes)` and served statically at `<iss>/.well-known/shc2-packs/<sha256>.bin` or `/packs/<sha256>.bin`.
- **Card contents**: The UTF-8 JSON envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` containing at least one of `"bundle"` or `"shlink"`, spoken on both encode and decode.
- **Embedded link**: A SMART Health Link object (`{ url, key, exp?, flag?, label?, v? }`) carried inside card contents under the JSON key `"shlink"`.
- **Linked record**: A remote record decrypted from an embedded link (an `application/shc2` card or a plain `application/fhir+json` Bundle). When it is a signed card whose binding commits to the scanned card's body, it is a **bound linked record**.

## 5. Card forms

Authentication and linking compose orthogonally over any card body:

| Form | Outer wrapper | Contents | Summary |
|---|---|---|---|
| **Unsigned card** | None (starts with `codec_ref`) | Bundle, link, or both | No issuer assertion; suits patient-reported or self-shared records. |
| **Hash-listed card** | `0x80 0x00 0x01` | Any card body | Issuer publishes signed static hash buckets; reader checks membership and revocation online. |
| **Signed card** | `0x80 0x00 0x02` | Any card body | Carries an inline signature (`ML-DSA-65` by default, or `ES384` for compact inline QR) and optional card binding (`bind_kind`). |
| **Summary with link** | Any | `{ bundle, shlink }` | Offline clinical summary immediately readable with no network, plus an embedded link to a fuller record. |
| **Link-only card** | Any | `{ shlink }` | Carries no inline health data, only an embedded link (commonly wrapped as a hash-listed card to authenticate the URL and decryption key before fetching). |
| **Bound linked record** | `0x80 0x00 0x02` (`bind_kind = 0x01`) | Remote card body | A signed `application/shc2` card fetched through an embedded link whose signature commits to `SHA-256` of the scanned card's body. |

## 6. Versioning

Four independent interface identifiers govern interoperability:

| Surface | Identifier | Scope |
|---|---|---|
| Card & framing protocol | `shc2` | Unsigned cards begin directly with `codec_ref`; optional outer authentication wrappers use the non-colliding `0x80 0x00` sentinel. |
| Merkle compression & pack format | `merkle-v1` (`SH2` / `MKV1`) | Fixed lossless decoder (`id: 3`, `shc2-merkle-decode.wasm`) + content-addressed pure-data `MKV1` objects (`manifest`, `schema`, `vocab`, `prior`, `table`, `view`, `text_model`) ([`spec/merkle-v1/SPEC.md`](merkle-v1/SPEC.md)). |
| WASM Engine ABI | `shc2-merkle` ABI (plus legacy `CODEC-ABI` `"0.2"`) | Zero-import, statically audited WebAssembly engine interface (`shc2_put_object`, `shc2_decode`, `shc2_encode`, `shc2_prepare`), speaking `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card contents ([`spec/codec-abi.md`](codec-abi.md)). |
| Signature verifier interface (`VERIFY-ABI`) | `0.1` | Policy-pinned zero-import WebAssembly verifier fallback (`memory`, `shc_alloc`, `shc_verify`). |

## 7. Glossary

| Term | Definition |
|---|---|
| **Binding** | A cryptographic commitment (`bind_kind = 0x01`, `binds_sha256`) inside a signed card equal to `SHA-256(bound_card_body)`. |
| **Host** | The runtime component of a reader that fetches/verifies `MKV1` packs, audits, instantiates, bounds, and invokes the `shc2-merkle` decoder or verifier WebAssembly module. |
| **Knowledge pack (`MKV1`)** | A set of SHA-256-addressed pure-data binary objects (`manifest`, `schema`, `vocab`, `prior`, `table`, `view`, `text_model`) that parameterizes the fixed `shc2-merkle` engine for a clinical domain or region without executable code. |
| **Loud treatment** | Mandatory reader presentation for failed cryptographic or revocation checks: non-dismissible failure banner, untrusted record styling, no positive trust wording anywhere on the page, and no automatic fetch of embedded links. |
| **Manifest** | A flat, self-contained `MKV1` object (`kind = 1`) listing the exact SHA-256 hashes of one `schema`, optional `text_model`, and ordered `vocab`, `prior`, `table`, and `view` objects needed to decode a card. |
| **Prepare / thinning** | Optional issuer-side preprocessing (`src/prepare.ts`, `src/budget.ts`) that shortens internal references (`resource:N`) or prunes low-priority fields to meet a QR byte budget *before* lossless `shc2-merkle` encoding. |
| **Registered codec** | A codec listed in `registry.json` under a positive integer id (`1` = built-in `raw`, `3` = unified `shc2-merkle`) with a mandatory pinned `sha256` for WASM entries. |

## 7. Specification map

| Topic | Document |
|---|---|
| Unified Merkle v1 wire format, `MKV1` object schemas, range coder & lossless decoder | [`spec/merkle-v1/SPEC.md`](merkle-v1/SPEC.md) |
| Authoring & publishing pure-data domain and regional `MKV1` packs | [`spec/merkle-v1/EXTENDING.md`](merkle-v1/EXTENDING.md) |
| Normative Merkle v1 test vectors & standalone verifier | [`spec/merkle-v1/VECTORS.md`](merkle-v1/VECTORS.md) |
| Bytes ↔ QR text and link text | [`spec/transport.md`](transport.md) |
| Card framing, codec reference, check, reserved tags | [`spec/card.md`](card.md) |
| Hash-listed cards, signed cards, JWKS/AKP, `VERIFY-ABI v0.1` | [`spec/auth.md`](auth.md) |
| Embedded links, `application/shc2`, binding, direct & manifest resolution | [`spec/linked-records.md`](linked-records.md) |
| Reader check order, trust states, labels, refusals, derived data | [`spec/reader.md`](reader.md) |
| Codec registry, SHA-256 pins, hash addressing | [`spec/registry.md`](registry.md) |
| WASM Engine ABI, card contents contract, host limits, static audit | [`spec/codec-abi.md`](codec-abi.md) |
| Shared `shc2-merkle` crate, pack authoring inputs, `prepare()` & budget thinning | [`spec/codec-kit.md`](codec-kit.md) |
| Executable protocol test vectors | [`spec/vectors/`](vectors/) |
