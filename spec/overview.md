# SMART Health Cards vNext — Specification Overview

Standing: Normative

This document defines the roles, canonical structure names, conformance rules, versioning, and glossary shared across the SMART Health Cards vNext (`shc2`) protocol specifications.

## 1. Conformance language

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**, **RECOMMENDED**, **MAY**, and **OPTIONAL** in all documents under `spec/` are to be interpreted as described in BCP 14 (RFC 2119 and RFC 8174) when, and only when, they appear in all capitals.

See the [conformance guide](conformance.md) for the scope of each specification and the corresponding executable checks. A proposal is normative for this revision only. Experimental releases may reuse codec ID 2 before public launch. The issuer and reader must agree on the release independently of the scanned card.

## 2. Choose the contents

A clinical card carries a Bundle, a SMART Health Link, or both, as defined by the [card contents contract](codec-abi.md). A reader MUST NOT treat recovery of a link as recovery of a linked record. Clinical requirements apply to an available Bundle. Evaluate inline and retrieved Bundles separately. The built-in [raw codec](../codecs/raw/FORMAT.md) also supports opaque bytes with no clinical interpretation.

For compact local addressing, issuers can give an entry `fullUrl: "resource:7"` and its resource `id: "7"`. The [FHIR codec](fhir-codec/SPEC.md#4-card-format) requires this pairing whenever the outer Bundle uses the `resource` scheme. It stores the number once. Other URI schemes keep their own IDs.

An issuer MAY declare clinical profiles in top-level Bundle.meta.profile. A reader assessing a supported card definition MUST evaluate the content against that definition. A declaration alone MUST NOT establish a match. The presence or absence of a Pack or declaration does not change the definition's requirements. A reader MAY use recognized declarations to prioritize local checks. A reader MUST NOT infer profile conformance from a specialized presentation. For example, entries can be sufficient to draw a chart while a required subject reference is missing. The [lab selection guide](../docs/recognition.md) describes how the reference viewer chooses views.

An issuer selects a card type such as blood pressure. Its definition describes the required FHIR content. The strict profile adds constraints to the open profile. A matching Bundle can be compressed using the recommended Pack, a collection of read-only data that helps a single FHIR codec predict common values. A Pack digest alone establishes no clinical claim.

A reader installs Base and the Packs for its supported types from a pinned release before scanning. A card with generic FHIR uses Base. A specialty card may use Base. When using a specialty Pack, it identifies that Pack by the full SHA-256 digest of its manifest. The optional regional IPS Pack requires an explicit installation. A reader without it can still read standard IPS cards.

## 3. Roles

| Role | Responsibility |
|---|---|
| **Issuer** | Selects and validates the final content, including any explicitly authorized thinning. May issue an unsigned card, sign the selected card body or include its salted digest in a signed list. Distributes verification keys when providing authentication. Hosting a linked record is a separate choice. |
| **Sending app** | Packs clinical or personal health data into a card (using the unified `fhir` encoder with a domain manifest, or built-in `raw`), encodes the card as QR text or link text, and presents or shares it. |
| **Reader** | Checks transport, framing and any authentication evidence before decoding. Resolves Packs under local policy, distinguishes recovered links from fetched records, and displays the appropriate trust state. |
| **Pack author** | Publishes permissionless, content-addressed pure-data `MKV1` Pack objects (`manifest`, `schema`, versioned atomic per-CodeSystem `vocab`s, `prior`, `table`, `view`, `text_model`) conforming to [`spec/fhir-codec/SPEC.md`](fhir-codec/SPEC.md) and [`spec/fhir-codec/EXTENDING.md`](fhir-codec/EXTENDING.md) without writing or distributing any executable WebAssembly code. |
| **Registry** | Maintains [`registry.json`](../registry.json), mapping positive integer codec identifiers (`1` = built-in `raw`, `2` = `fhir`) to SHA-256-pinned runtime definitions and documenting published Packs. |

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
  │  id=2 (fhir): resolve SHA-256 MKV1 Pack objects          (spec/fhir-codec/SPEC.md)
  │  and run fixed lossless shc2-merkle-decode.wasm;
  │  id=1 (raw): pass bytes verbatim with zero WASM          (spec/registry.md)
  ▼
Clinical contents: Bundle and/or Embedded link              (spec/codec-abi.md, spec/fhir-codec/SPEC.md)
  │  optional link resolution (direct GET or manifest POST)  (spec/linked-records.md)
  ▼
Linked record (bound signed card, hash-listed card, or FHIR) (spec/linked-records.md, spec/reader.md)
```

- **QR text**: `shc2:/<digits>` or `https://<host>/<path>#shc2:/<digits>`, carried in a QR symbol.
- **Link text**: `[<viewer-url>]shc2:/b/<base64url>`, for copying, pasting, or messaging (not for QR symbols).
- **Card**: The raw byte sequence transported by QR text, link text, or an `application/shc2` file. Every card ends with a 2-byte **check**.
- **Card body**: `codec_ref || codec_input` (without the trailing 2-byte check and without any outer authentication wrapper). Signatures, hash-list digests, and linked-record bindings all operate on the exact card body.
- **Codec reference**: A canonical unsigned LEB128 registered codec identifier (`id = 1` built-in `raw`, `id = 2` unified `fhir`), or `0x00` followed by a 32-byte SHA-256 digest for legacy/custom hash-addressed WASM codecs.
- **Check**: The first 2 bytes of `SHA-256` over all preceding bytes of the card, guarding against truncation or accidental corruption.
- **Authentication wrapper**: Optional outer framing introduced by the non-canonical LEB128 sentinel `0x80 0x00` followed by a 1-byte wrapper kind tag (`0x01` hash-listed card, `0x02` signed card).
- **Merkle v1 decoder (`fhir`)**: The single fixed, domain-agnostic, zero-import lossless WebAssembly decoder (`shc2-merkle-decode.wasm`, registered `id: 2`) that decodes any `SH2` card payload using only SHA-256-verified pure-data `MKV1` objects.
- **Knowledge pack (`MKV1`)**: Immutable, content-addressed pure-data binary objects (`manifest`, `schema`, `vocab`, `prior`, `table`, `view`, `text_model`) addressed by `SHA-256(bytes)` and served statically at `<iss>/.well-known/shc2-packs/<sha256>.bin` or `/packs/<sha256>.bin`.
- **Clinical card contents**: The UTF-8 JSON envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` containing at least one of `"bundle"` or `"shlink"`, spoken on both encode and decode.
- **Embedded link**: A SMART Health Link object (`{ url, key, exp?, flag?, label?, v? }`) carried inside card contents under the JSON key `"shlink"`.
- **Linked record**: A remote record decrypted from an embedded link (an `application/shc2` card or a plain `application/fhir+json` Bundle). When it is a signed card whose binding commits to the scanned card's body, it is a **bound linked record**.

## 5. Card forms

Authentication and linking compose orthogonally over any card body:

| Form | Outer wrapper | Contents | Summary |
|---|---|---|---|
| **Unsigned card** | None (starts with `codec_ref`) | Any card body | No issuer assertion; suits patient-reported or self-shared records. |
| **Hash-listed card** | `0x80 0x00 0x01` | Any card body | Issuer publishes [scheduled binary evidence](evidence.md) or signed JSON lists. Readers check membership and revocation as of a verified snapshot. |
| **Signed card** | `0x80 0x00 0x02` | Any card body | Carries an inline signature (`ML-DSA-65` by default, or `ES384` for compact inline QR) and optional card binding (`bind_kind`). |
| **Summary with link** | Any | `{ bundle, shlink }` | Offline clinical summary immediately readable with no network, plus an embedded link to a fuller record. |
| **Link-only card** | Any | `{ shlink }` | Carries no inline health data, only an embedded link (commonly wrapped as a hash-listed card to authenticate the URL and decryption key before fetching). |
| **Bound linked record** | `0x80 0x00 0x02` (`bind_kind = 0x01`) | Remote card body | A signed `application/shc2` card fetched through an embedded link whose signature commits to `SHA-256` of the scanned card's body. |

## 6. Versioning

Four independent interface identifiers govern interoperability:

| Surface | Identifier | Scope |
|---|---|---|
| Card & framing protocol | `shc2` | Unsigned cards begin directly with `codec_ref`; optional outer authentication wrappers use the non-colliding `0x80 0x00` sentinel. |
| FHIR Codec & Pack wire format | `SH2` / `MKV1` | Fixed lossless decoder (`id: 2`, `shc2-merkle-decode.wasm`) + content-addressed pure-data `MKV1` objects (`manifest`, `schema`, `vocab`, `prior`, `table`, `view`, `text_model`) ([`spec/fhir-codec/SPEC.md`](fhir-codec/SPEC.md)). |
| WASM Engine ABI | `fhir` ABI (plus legacy `CODEC-ABI` `"0.2"`) | Zero-import, statically audited WebAssembly engine interface (`shc2_put_object`, `shc2_decode`, `shc2_encode`, `shc2_last_breakdown`), speaking `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }` card contents ([`spec/codec-abi.md`](codec-abi.md)). |
| Signature verifier interface (`VERIFY-ABI`) | `0.1` | Policy-pinned zero-import WebAssembly verifier fallback (`memory`, `shc_alloc`, `shc_verify`). |

## 7. Glossary

| Term | Definition |
|---|---|
| **Binding** | A cryptographic commitment (`bind_kind = 0x01`, `binds_sha256`) inside a signed card equal to `SHA-256(bound_card_body)`. |
| **Host** | The runtime component of a reader that fetches/verifies `MKV1` packs, audits, instantiates, bounds, and invokes the `fhir` decoder or verifier WebAssembly module. |
| **Knowledge pack (`MKV1`)** | A set of SHA-256-addressed pure-data binary objects (`manifest`, `schema`, `vocab`, `prior`, `table`, `view`, `text_model`) that parameterizes the fixed `fhir` engine for a clinical domain or region without executable code. |
| **Loud treatment** | Mandatory reader presentation for failed cryptographic or revocation checks: non-dismissible failure banner, untrusted record styling, no positive trust wording anywhere on the page, and no automatic fetch of embedded links. |
| **Manifest** | A flat, self-contained `MKV1` object (`kind = 1`) listing the exact SHA-256 hashes of one `schema`, optional `text_model`, and ordered `vocab`, `prior`, `table`, and `view` objects needed to decode a card. |
| **Prepare / thinning** | The issuer may review [ordering](../cards/order/README.md) and [content selection](../src/card-issuer.ts) separately before encoding the selected Bundle losslessly. |
| **Registered codec** | A codec listed in `registry.json` under a positive integer id (`1` = built-in `raw`, `2` = unified `fhir`) with a mandatory pinned `sha256` for WASM entries. |

## 8. Specification map

| Topic | Document |
|---|---|
| FHIR Codec wire format, `MKV1` object schemas, range coder & lossless decoder | [`spec/fhir-codec/SPEC.md`](fhir-codec/SPEC.md) |
| Authoring & publishing pure-data `MKV1` Packs | [`spec/fhir-codec/EXTENDING.md`](fhir-codec/EXTENDING.md) |
| FHIR Codec fixtures and standalone verifier | [`spec/fhir-codec/VECTORS.md`](fhir-codec/VECTORS.md) |
| Bytes ↔ QR text and link text | [`spec/transport.md`](transport.md) |
| Card framing, codec reference, check, reserved tags | [`spec/card.md`](card.md) |
| Hash-listed cards, signed cards, JWKS/AKP, `VERIFY-ABI v0.1` | [`spec/auth.md`](auth.md) |
| Scheduled binary snapshots, mirror updates and offline verification | [Issuer evidence](evidence.md) |
| Optional preparation of a compact patient summary | [Compact IPS](compact-ips.md) |
| Embedded links, `application/shc2`, binding, direct & manifest resolution | [`spec/linked-records.md`](linked-records.md) |
| Reader check order, trust states, labels, refusals, derived data | [`spec/reader.md`](reader.md) |
| Codec registry, SHA-256 pins, hash addressing | [`spec/registry.md`](registry.md) |
| WASM Engine ABI, card contents contract, host limits, static audit | [`spec/codec-abi.md`](codec-abi.md) |
| Reference implementation, Pack authoring inputs and issuer tools | [`spec/codec-kit.md`](codec-kit.md) |
| Annotated wire examples and independent reader | [`spec/vectors/README.md`](vectors/README.md) |
