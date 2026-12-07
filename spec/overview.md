# SMART Health Cards vNext — Specification Overview

Standing: Normative

This document defines the roles, canonical structure names, conformance rules, versioning, and glossary shared across the SMART Health Cards vNext (`shc2`) protocol specifications.

## 1. Conformance language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in all documents under `spec/` are to be interpreted as described in BCP 14 (RFC 2119 and RFC 8174) when, and only when, they appear in all capitals.

## 2. Roles

| Role | Responsibility |
|---|---|
| **Issuer** | Creates and authenticates cards for a subject (by publishing signed hash-list buckets, signing cards directly, or hosting encrypted linked records) and publishes its public keys at `/.well-known/jwks.json`. |
| **Sending app** | Packs clinical or personal health data into a card (using a codec encoder), encodes the card as QR text or link text, and presents or shares it. |
| **Reader** | Accepts QR text or link text, validates integrity and authentication before running any codec, executes the codec in a sandbox under host policy limits, resolves any linked records, and displays the decoded FHIR Bundle with accurate trust labels. |
| **Codec author** | Publishes a zero-import WebAssembly codec conforming to [CODEC-ABI v0.2](codec-abi.md) speaking `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card contents, along with its wire format, FHIR mapping, and (for canonical codecs) its closed FHIR R4 profiles (mirrored in `model.d.ts` and `model.schema.json`), bit-for-bit idempotent round-trip tests, and refuse-rather-than-approximate encoder. |
| **Registry** | Maintains [`registry.json`](../registry.json), mapping immutable positive integer codec identifiers to SHA-256-pinned WebAssembly module bytes. |

## 3. Canonical structure names

Specifications, implementations, and user interfaces use one name for each protocol artifact:

```text
QR text or link text                                         (spec/transport.md)
  │  digits → bytes  or  base64url → bytes
  ▼
Card
  ├─ optional Authentication wrapper (0x80 0x00 || tag …)    (spec/card.md, spec/auth.md)
  ├─ Card body: Codec reference || Codec input               (spec/card.md)
  └─ Check: 2-byte SHA-256 prefix                            (spec/card.md)
  │  resolve codec by registry id or SHA-256; run in sandbox (spec/registry.md, spec/codec-abi.md)
  ▼
Card contents: FHIR Bundle and/or Embedded link              (spec/codec-abi.md)
  │  optional link resolution (direct GET or manifest POST)  (spec/linked-records.md)
  ▼
Linked record (bound signed card, hash-listed card, or FHIR) (spec/linked-records.md, spec/reader.md)
```

- **QR text**: `shc2:/<digits>` or `https://<host>/<path>#shc2:/<digits>`, carried in a QR symbol.
- **Link text**: `[<viewer-url>]shc2:/b/<base64url>`, for copying, pasting, or messaging (not for QR symbols).
- **Card**: The raw byte sequence transported by QR text, link text, or an `application/shc2` file. Every card ends with a 2-byte **check**.
- **Card body**: `codec_ref || codec_input` (without the trailing 2-byte check and without any outer authentication wrapper). Signatures, hash-list digests, and linked-record bindings all operate on the exact card body.
- **Codec reference**: Either a canonical unsigned LEB128 registered codec identifier (`id >= 1`) or `0x00` followed by the 32-byte SHA-256 digest of a hash-addressed codec module.
- **Check**: The first 2 bytes of `SHA-256` over all preceding bytes of the card, guarding against truncation or accidental corruption.
- **Authentication wrapper**: Optional outer framing introduced by the non-canonical LEB128 sentinel `0x80 0x00` followed by a 1-byte wrapper kind tag (`0x01` hash-listed card, `0x02` signed card).
- **Codec**: A zero-import, statically audited WebAssembly module implementing [CODEC-ABI v0.2](codec-abi.md) that turns `codec_input` bytes into card contents.
- **Card contents**: The UTF-8 JSON envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` containing at least one of `"bundle"` or `"shlink"`, spoken unconditionally on both `shc_encode` and `shc_decode` by every codec.
- **Embedded link**: A SMART Health Link object (`{ url, key, exp?, flag?, label?, v? }`) carried inside card contents under the JSON key `"shlink"`.
- **Linked record**: A remote record decrypted from an embedded link (an `application/shc2` card or a plain `application/fhir+json` Bundle). When it is a signed card whose binding commits to the scanned card's body, it is a **bound linked record**.

## 4. Card forms

Authentication and linking compose orthogonally over any card body:

| Form | Outer wrapper | Contents | Summary |
|---|---|---|---|
| **Unsigned card** | None (starts with `codec_ref`) | Bundle, link, or both | No issuer assertion; suits patient-reported or self-shared records. |
| **Hash-listed card** | `0x80 0x00 0x01` | Any card body | Issuer publishes signed static hash buckets; reader checks membership and revocation online. |
| **Signed card** | `0x80 0x00 0x02` | Any card body | Carries an inline signature (`ML-DSA-65` by default) and optional card binding (`bind_kind`). |
| **Summary with link** | Any | `{ bundle, shlink }` | Offline clinical summary immediately readable with no network, plus an embedded link to a fuller record. |
| **Link-only card** | Any | `{ shlink }` | Carries no inline health data, only an embedded link (commonly wrapped as a hash-listed card to authenticate the URL and decryption key before fetching). |
| **Bound linked record** | `0x80 0x00 0x02` (`bind_kind = 0x01`) | Remote card body | A signed `application/shc2` card fetched through an embedded link whose signature commits to `SHA-256` of the scanned card's body. |

## 5. Versioning

Three independent interface identifiers govern interoperability:

| Surface | Identifier | Scope |
|---|---|---|
| Card & framing protocol | `shc2` | Unsigned cards begin directly with `codec_ref`; optional outer authentication wrappers use the non-colliding `0x80 0x00` sentinel. |
| Codec interface (`CODEC-ABI`) | `"abi": "0.2"` | Zero-import, statically audited WebAssembly codec interface exporting `memory`, `shc_alloc`, `shc_decode`, `shc_info`, and optional `shc_encode`, speaking `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card contents. |
| Signature verifier interface (`VERIFY-ABI`) | `0.1` | Policy-pinned zero-import WebAssembly verifier fallback (`memory`, `shc_alloc`, `shc_verify`). |

## 6. Glossary

| Term | Definition |
|---|---|
| **Binding** | A cryptographic commitment (`bind_kind = 0x01`, `binds_sha256`) inside a signed card equal to `SHA-256(bound_card_body)`. |
| **Canonical codec** | A codec with `canonical: true` governed by closed FHIR R4 profiles (mirrored in `model.d.ts` and `model.schema.json`), speaking `{ "bundle"?, "shlink"? }` card contents, whose wire format guarantees bit-for-bit idempotent round-trip (`shc_encode(shc_decode(wire)) === wire`), and whose encoder refuses rather than approximates. |
| **Hash-addressed codec** | A codec referenced by `0x00 || sha256(wasm)` rather than by a registry integer id. |
| **Host** | The runtime component of a reader that audits, instantiates, bounds, and invokes a codec or verifier WebAssembly module. |
| **Loud treatment** | Mandatory reader presentation for failed cryptographic or revocation checks: non-dismissible failure banner, untrusted record styling, no positive trust wording anywhere on the page, and no automatic fetch of embedded links. |
| **Registered codec** | A codec listed in `registry.json` under a positive integer id with a mandatory pinned `sha256`. |
| **String pool** | The byte-aligned `\0`-delimited UTF-8 text compression section shared by domain codecs ([`spec/codec-kit.md`](codec-kit.md)). |

## 7. Specification map

| Topic | Document |
|---|---|
| Bytes ↔ QR text and link text | [`spec/transport.md`](transport.md) |
| Card framing, codec reference, check, reserved tags | [`spec/card.md`](card.md) |
| Sandboxed codec ABI, card contents contract, host limits, static audit | [`spec/codec-abi.md`](codec-abi.md) |
| Codec registry, SHA-256 pins, hash addressing | [`spec/registry.md`](registry.md) |
| Shared codec kit (`strpool`, `shlink`, `fhir_bundle`, `wasm_abi`, `TPK1`) | [`spec/codec-kit.md`](codec-kit.md) |
| Hash-listed cards, signed cards, JWKS/AKP, `VERIFY-ABI v0.1` | [`spec/auth.md`](auth.md) |
| Embedded links, `application/shc2`, binding, direct & manifest resolution | [`spec/linked-records.md`](linked-records.md) |
| Reader check order, trust states, labels, refusals, derived data | [`spec/reader.md`](reader.md) |
| Executable test vectors | [`spec/vectors/`](vectors/) |
