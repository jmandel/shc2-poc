# Linked Records and Self-Hosted `application/shc2`

Standing: Normative

This specification defines how an embedded SMART Health Link carried inside a card resolves to one or more encrypted remote linked records — including self-hosted `application/shc2` cards cryptographically bound to the scanned card — in both direct `U`-flag and manifest `POST` modes. Reference implementation: [`src/shl.ts`](../src/shl.ts) and [`web/core/viewer/load.ts`](../web/core/viewer/load.ts).

## 1. Embedded link (`shlink`) resolution semantics

A codec emitting card contents ([`spec/codec-abi.md`](codec-abi.md#4-card-contents-contract)) MAY carry an `"shlink"` object (JSON schema defined in [`spec/codec-abi.md`](codec-abi.md#41-embedded-link-object-shlink)) alongside an offline FHIR `"bundle"` (**summary with link**) or by itself (**link-only card**). Readers interpret its fields during resolution as follows:

- **`url`:** Target endpoint serving either a direct compact JWE (when `flag` contains `"U"`) or a SMART Health Links manifest (otherwise), subject to the HTTPS-only rule in Section 3.
- **`key`:** Unpadded 43-character base64url AES-256-GCM decryption key; readers MUST verify that the decoded key is exactly 32 bytes before decrypting any response.
- **`exp`:** Optional Unix timestamp (seconds); if present and `now > exp`, readers MUST refuse to resolve the link before issuing any network request.
- **`flag`:** Optional SMART Health Links mode flags: `"U"` selects direct single-file `GET` (Section 3.1), `"L"` indicates a long-term link, and `"P"` requires a user-supplied passcode on manifest `POST` (Section 3.2).
- **`label`:** Optional human-readable description displayed to the user for the linked record.
- **`v`:** Optional SMART Health Links protocol version (defaults to `1` when omitted).

A link-only card MAY be wrapped in a hash-listed authentication wrapper (`0x80 0x00 0x01`, [`spec/auth.md`](auth.md#2-hash-listed-cards-0x80-0x00-0x01)) so the issuer authenticates both `url` and `key` before any network request to `url` is made.

## 2. Compact JWE encryption & media types

Every linked file is encrypted as a 5-part RFC 7516 compact JWE:

```text
<protected_b64u>..<iv_b64u>.<ciphertext_b64u>.<tag_b64u>
```

- **Encrypted Key (segment 2):** MUST be empty (`""`).
- **Protected header parameters:**
  - `alg`: MUST be `"dir"`.
  - `enc`: MUST be `"A256GCM"` (96-bit / 12-byte IV, 128-bit / 16-byte authentication tag, AAD = `ASCII(protected_b64u)`).
  - `cty`: Media type of the plaintext (defaults to `"application/octet-stream"` if omitted).
  - `zip`: OPTIONAL `"DEF"` (RFC 1951 raw DEFLATE) ONLY on non-`application/shc2` payloads. Any other `zip` value MUST be rejected.

### 2.1 `application/shc2` and prohibition of `zip: "DEF"`

`application/shc2` is the provisional media type for raw binary SHC2 card bytes (typically a signed card with `bind_kind = 0x01`).

- Because an SHC2 card is already compressed by its codec, senders MUST NOT apply `zip: "DEF"` when encrypting `application/shc2`.
- Readers **MUST reject** any JWE whose effective content type (after manifest precedence, Section 3.3) has base media type `application/shc2` and whose protected header sets `zip: "DEF"`.

### 2.2 Supported linked file classifications

Readers classify decrypted files by the lowercase base media type (stripping any `;` parameters):

| Base media type | Classification | Handling |
|---|---|---|
| `application/shc2` | SHC2 card bytes | Parsed via `parseEnvelope()`, checked for auth & card binding BEFORE decode, then decoded via the registered codec (`fhir` id `2` or built-in `raw` id `1`; [`spec/codec-abi.md`](codec-abi.md)). |
| `application/fhir+json` | Plain FHIR Bundle | Parsed as JSON (`resourceType === "Bundle"`); legacy SMART Health Links v1.0 sibling fallback. Always labelled `"Unsigned linked record"`. |
| `application/smart-health-card` | Legacy SHC v1.x JWS payload | Classified as legacy SHC JWS string(s) in `resolveShl()`. |
| Any other media type | Raw bytes | Preserved in `rawFiles` / `files` without decoding. |

## 3. Link resolution modes

**HTTPS-only rule:** Production readers MUST verify that every network request URL — both `shlink.url` and every resolved manifest `entry.location` URL — uses the `https://` scheme, rejecting plaintext `http://` and non-HTTPS schemes before issuing any request to prevent recipient leakage and SSRF. Local or development overrides require explicit out-of-band host configuration.

### 3.1 Direct single-file mode (`flag` contains `"U"`)

Static-hostable with zero server logic (ideal for static sites, object storage, and CDNs):

1. Enforce the HTTPS-only rule on `shlink.url`.
2. Append `recipient=<encodeURIComponent(recipient)>` to `shlink.url` (using `&` if `url` already contains `?`, otherwise `?`).
3. Issue `GET` to the resulting URL.
4. Decrypt the response body as a single compact JWE and classify it using `header.cty`.

### 3.2 Manifest mode (`flag` does not contain `"U"`)

Supports passcodes (`P`), long-term links (`L`), multi-file payloads, and legacy `application/fhir+json` sibling fallbacks:

1. Enforce the HTTPS-only rule on `shlink.url`.
2. If `shlink.flag` includes `"P"` and no passcode was supplied, fail immediately without sending a request.
3. Issue `POST shlink.url` with `content-type: application/json` and JSON body `{ "recipient": "<recipient>", "passcode"?: "<passcode>" }`.
4. Parse the JSON response requiring a `files` array of manifest entries `{ contentType: string, location?: string, embedded?: string }`.
5. For each entry in `files` (preserving manifest order):
   - If `embedded` is a non-empty string, use it directly as the compact JWE.
   - Otherwise, resolve `location` (absolute `https://` URL or relative path resolved against `shlink.url`), enforce the HTTPS-only rule on the resolved URL, and fetch the compact JWE via `GET`.
   - Decrypt the JWE, determine its effective content type (Section 3.3), enforce the `zip: "DEF"` prohibition for `application/shc2`, and classify the file.

> **Deployment note:** Manifest `POST` resolution is fully specified and implemented in the reader (`src/shl.ts` and `web/core/viewer/load.ts`), and is covered by automated tests. It is **not** demonstrated live on the static GitHub Pages site (`https://lab.smarthealth.cards/`), which can only serve static `GET` responses (Direct `U`-flag mode).

### 3.3 Manifest `contentType` precedence

In manifest mode, each manifest entry's `contentType` takes precedence over the JWE protected header's `cty` when `entry.contentType` is non-empty:

```text
effective_content_type = entry.contentType || jwe_header.cty || "application/octet-stream"
```

The `zip: "DEF"` prohibition for `application/shc2` MUST be checked against `effective_content_type` (both during `decryptShlJwe` against `cty` and after applying manifest `entry.contentType` precedence).

### 3.4 Multi-file manifests & legacy fallback

A manifest MAY list multiple `application/shc2` files (for example, a longitudinal IPS alongside a 14-day CGM record) and MAY also include one or more sibling `application/fhir+json` entries so legacy SMART Health Links v1.0 readers can still read plain FHIR JSON.

- When a manifest contains one or more `application/shc2` files, an SHC2-aware reader **MUST** process and make available **every** `application/shc2` file in manifest order (not just the first) and ignores sibling `application/fhir+json` fallbacks.
- When a manifest contains zero `application/shc2` files, the reader falls back to every `application/fhir+json` Bundle in manifest order and labels each as `"Unsigned linked record"`.

## 4. Card binding (`binds_sha256`)

To bind a remote signed `application/shc2` card to the scanned card that carried its embedded link:

1. When parsing the scanned card (`parseEnvelope`), the reader retains `scanned_card_body` — the exact inner `codec_ref || codec_input` bytes (without the outer 2-byte check or any outer authentication wrapper).
2. The reader computes:
   ```text
   expected_bound_sha256 = SHA-256(scanned_card_body)   // 32 raw bytes
   ```
3. For each decrypted `application/shc2` file with a signed-card wrapper (`0x80 0x00 0x02`), the reader verifies BOTH the cryptographic signature (using a post-quantum-only algorithm policy by default — see Section 4.1) AND that `bind_kind === 0x01` with `binds_sha256 === expected_bound_sha256` **before** running the remote card's codec.
4. If the signature is valid and `binds_sha256` matches, the linked record is a **bound linked record** (positive trust label). If the signature is valid but `bind_kind === 0x00` or `binds_sha256` differs, the linked record MUST be shown with loud untrusted treatment: `"Signed by <iss>, but not issued for this card"` ([`spec/reader.md`](reader.md#2-trust-states-and-label-wording)).

If a decrypted `application/shc2` file carries a hash-listed wrapper (`0x80 0x00 0x01`), the reader runs the full hash-list check ([`spec/auth.md`](auth.md#25-verification--revocation-rules)) before decoding it. If it is unsigned, the reader labels it `"Unsigned linked record"`.

### 4.1 Post-quantum-only default for linked `application/shc2`

Because linked `application/shc2` records travel over HTTPS rather than inside a single QR symbol, they have no QR size constraint. Readers SHOULD enforce a post-quantum-only algorithm policy by default (`allowedLinkedAlgs: [AUTH_ALG.ML_DSA_65]`, [`spec/auth.md`](auth.md#32-algorithm-agility-alg_id)) rather than accepting classical transitional `ES384` signatures on linked records.

### 4.2 Revoking hash-listed link-only cards

Because `binds_sha256 = SHA-256(scanned_card_body)` commits only to the inner `card_body` (excluding any outer `0x80 0x00 0x01` hash-listed wrapper), an adversary who strips a revoked hash-listed wrapper from a scanned link-only card obtains an unsigned card carrying the same `shlink` whose bound remote `application/shc2` record still satisfies `binds_sha256`.

Therefore, to revoke a linked record, the issuer **MUST** disable or delete the hosted JWE or manifest at `shlink.url` (not merely mark the outer hash-listed card revoked in its hash bucket). *(If envelope-level binding to the outer authenticated wrapper were ever desired in a future protocol revision, a new self-delimiting `bind_kind = 0x02` tag could commit to the outer envelope bytes.)*

## 5. Bounded inflate & host-policy limits

Resource limits on linked records are **host and implementer policy decisions** (consistent with [`spec/codec-abi.md`](codec-abi.md#7-host-policy-resource-limits)):

- **Bounded raw DEFLATE inflate (`maxInflateBytes`):** Whenever `zip: "DEF"` is inflated on a non-`application/shc2` payload (such as `application/fhir+json`), the reader MUST stream-decompress and abort immediately if the inflated byte count exceeds the host's configured `maxInflateBytes` limit, defending against zip bombs.
  - *Recommended mobile web viewer default:* `32 MiB` (`DEFAULT_MAX_INFLATE_BYTES = 33,554,432` bytes in [`src/shl.ts`](../src/shl.ts)).
  - Server/EHR hosts MAY configure higher bounds (or pass a custom `maxInflateBytes` option).
- **Linked-record codec input limit (`linkedInputBytes`):** Because remote `application/shc2` cards are not bounded by single-symbol QR capacity, hosts apply a separate configurable input policy when decoding linked records.
  - The [host policy example](../src/host.ts) specifies 16 MiB for linked inputs. See the [enforcement limits](codec-abi.md#7-host-policy-resource-limits) before relying on the browser demo for untrusted input. Decode according to the codec selected by the linked card.
  - Server/EHR hosts MAY configure higher bounds freely.
