# Signing, Post-Quantum Auth & Embedded SMART Health Links

A dense QR card is unsigned by default so patient-reported records can be shared offline with no issuer infrastructure. When a reader needs cryptographic assurance of who issued a card, Protocol v0.2 adds three composable post-quantum signing modes — all using FIPS 204 `ML-DSA-65` — plus native `1A` embedded SMART Health Links (`shlink`).

Every signing mode operates on the exact `inner_card_body` (`codec_ref || codec_input`, without the trailing 2-byte check) so authentication stays completely orthogonal to codec logic. Codecs never see signatures, salts, or issuer keys.

## Overview of Authentication Modes

| Mode | Wire Prefix | Card Overhead | Transport | Network Needed? | Revocable? | Best For |
|---|---|---:|---|---|---|---|
| **Mode A** (Unsigned) | *(none — starts with canonical `codec_ref`)* | `0 B` | QR (`shc2:/`) or link (`shc2:/b/`) | No | No | Patient-reported logs, self-shared summaries |
| **Mode E** (Published List of Hashes) | `0x80 0x00 0x01` | `20 + len(iss)` B (~41 B) | QR (`shc2:/`) | Yes (bucket + JWKS) | Yes (instant via bucket) | Issuer-signed QR cards with no SHL server and built-in revocation |
| **Mode F** (Self-Hosted `application/shc2` via SHLink) | *(unsigned QR card with `1A` `shlink`)* | `0 B` beyond `shlink` | QR (`shc2:/`) + HTTPS SHL (Direct `U`-flag or Manifest `POST`) | Yes (SHL JWE + JWKS) | Yes (SHL server / expiry) | Offline QR summary + encrypted remote Mode D `application/shc2` card (`binds_sha256`-bound) |
| **Mode D** (Inline Agile Signature) | `0x80 0x00 0x02` | `~3,325–3,380 B` (`ML-DSA-65`) | Link (`shc2:/b/`) or remote SHL `application/shc2` file | Only if JWKS not cached | No (inline); yes via SHL | Air-gapped / offline `shc2:/b/` links and self-hosted remote `application/shc2` SHLink payloads |
| **Mode E+F** (Authenticated SHLink-Only) | `0x80 0x00 0x01` wrapping `1A` SHLink-only card | `20 + len(iss)` B (~41 B) | Compact QR (e.g., Version 10-L) + HTTPS SHL | Yes (bucket, then SHL) | Yes (bucket + SHL) | Zero-PHI QR whose Health Link URL + decryption key are verified **before** any HTTP fetch |

Reference implementations:
- Framing (`packAuthHashCheck`, `packAuthSigned`, `parseEnvelope`) and domain-separated signing/hashing inputs: `src/card.ts`
- `ML-DSA-65` signing, JWKS/AKP helpers, Mode D inline signature verification (`verifyCardInline`), and Mode E hash buckets: `src/auth.ts`
- SMART Health Links JWE encryption/decryption and Direct/Manifest resolver (`application/shc2` and `application/fhir+json`): `src/shl.ts`
- Native-first, policy-pinned WASM verifier (`VERIFY-ABI v0.1`): `verify/verifier.ts`

---

## 1. Non-Colliding Layer 2 Sentinel (`0x80 0x00`)

Every card — signed or unsigned — ends with a 2-byte integrity check (`CHECK_BYTES = 2`): the first 2 bytes of `SHA-256(everything_before_check)`. A host verifies and strips this trailing check first via `parseEnvelope()` (`src/card.ts`) before inspecting the card body.

### Layer 1 (Unsigned v0.1 / Mode A)

An unsigned card body (`inner_card_body`) starts with a codec reference:

- **Registered codec (`id >= 1`):** canonical unsigned LEB128 (`1..127` takes 1 byte; `128..16,383` takes 2 bytes; etc.).
- **Unregistered / content-addressed codec (`id == 0`):** single byte `0x00` followed by the 32-byte SHA-256 digest of the codec WASM module.

```text
Layer 1 (Mode A, unsigned):
┌───────────────────┬─────────────────────┬─────────────┐
│ codec_ref (1+ B)  │ codec_input (N B)   │ check (2 B) │
└───────────────────┴─────────────────────┴─────────────┘
└───────────── inner_card_body ───────────┘
```

### Why `0x80 0x00` Never Collides with v0.1 Cards

In canonical unsigned LEB128:
- The value `0` is encoded in one byte as `0x00`.
- Every multi-byte canonical encoding has a **non-zero** final byte (otherwise the trailing `0x00` byte adds zero high bits and violates shortest-form encoding).

Therefore, the 2-byte non-canonical LEB128 sequence `0x80 0x00` can **never** begin any valid Layer 1 card. Protocol v0.2 reserves `0x80 0x00` as the Layer 2 outer authentication envelope sentinel, followed by a 1-byte envelope tag:

| Sentinel + Tag | Constant (`src/card.ts`) | Meaning |
|---|---|---|
| `0x80 0x00 0x01` | `AUTH_TAG_HASH_CHECK` | Mode E — Online Issuer Hash Check (k-anonymous signed hash bucket) |
| `0x80 0x00 0x02` | `AUTH_TAG_INLINE_SIG` | Mode D — Inline Agile Signature |
| `0x80 0x00 0x03..0xFF` | *(reserved)* | Rejected by v0.2 hosts as unsupported |

The outer 2-byte SHA-256 check always covers the **entire** outer envelope (`0x80 0x00 || tag || auth_fields || inner_card_body`). The wrapped `inner_card_body` carries no inner duplicate check.

---

## 2. Mode E (`0x80 0x00 0x01`) — Published List of Hashes (`ML-DSA-65` k-Anonymous Buckets)

Mode E adds post-quantum issuer authentication and instant revocation to a single phone-scannable QR code at a cost of ~41 bytes, without requiring a per-card SHL server.

### Binary Wire Layout

```text
0x80 0x00 0x01 || iss_len(1 B) || iss_utf8(iss_len B) || salt(16 B) || inner_card_body || check(2 B)
```

| Field | Size | Encoding |
|---|---:|---|
| Sentinel + Tag | 3 B | Fixed bytes `0x80 0x00 0x01` (`AUTH_TAG_HASH_CHECK`). |
| `iss_len` | 1 B | Unsigned integer `1..255` giving the UTF-8 byte length of `iss_utf8`. |
| `iss_utf8` | `1..255 B` | Issuer host/path with `https://` scheme and trailing `/` stripped (e.g., `lab.smarthealth.cards` = 21 bytes). Hosts prepend `https://` unless an explicit scheme is present. |
| `salt` | 16 B | 128-bit cryptographically random per-card salt, preventing correlation of identical records or offline dictionary probing of published buckets. |
| `inner_card_body` | `1+ B` | Standard Layer 1 `codec_ref || codec_input` (validated structurally before packing). |
| `check` | 2 B | First 2 bytes of `SHA-256` over all preceding bytes. |

### Domain-Separated Salted Digest

Both issuer and verifier compute the 32-byte card digest (`computeSaltedCardHash()` in `src/auth.ts`, `buildHashDigestInput()` in `src/card.ts`):

```text
digest = SHA-256("shc2-hash-v1\0" || salt(16 B) || inner_card_body)
```

Where `"shc2-hash-v1\0"` is the 13-byte ASCII prefix `73 68 63 32 2d 68 61 73 68 2d 76 31 00`. The digest is formatted as 64 lowercase hexadecimal characters (`digest_hex`).

### Bucket URL and k-Anonymity

The issuer partitions all active card digests into static files indexed by the first 4 lowercase hex characters (2 bytes / 16 bits, yielding up to 65,536 static buckets):

```text
https://<iss>/.well-known/shc2-hashes/<4-hex>.json
```

For example, if `digest_hex` begins with `a3f9…`, the verifier fetches:

```text
https://lab.smarthealth.cards/.well-known/shc2-hashes/a3f9.json
```

Because the viewer requests only a 16-bit prefix rather than the full 256-bit digest, the issuer's CDN or static file host never learns which specific card in that bucket is being verified (k-anonymity). Static buckets are CDN-cacheable and require zero dynamic server logic.

*(Note: `verifyCardOnlineHashBucket()` in `src/auth.ts` accepts a configurable `prefixLen`; the viewer queries 4-hex buckets first and falls back to 2-hex buckets on HTTP 404.)*

### Signed Bucket File Format

Each bucket file is a UTF-8 JSON object wrapping a compact JWS (`{ "jws": "<header>.<payload>.<sig>" }`):

```json
{
  "jws": "eyJhbGciOiJNTC1EU0EtNjUiLCJ0eXAiOiJzaGMyLWhhc2gtYnVja2V0K2p3dCIsImtpZCI6ImIzSjgyeVR1WG1VZ2dkNTFNVXJ0M1lLME1iY256R0dmZHprY1BDVkMtczgifQ.eyJpc3MiOiJodHRwczovL2xhYi5zbWFydGhlYWx0aC5jYXJkcyIsInByZWZpeCI6ImEzZjkiLCJpYXQiOjE3NjQ5MDAwMDAsImhhc2hlcyI6WyJhM2Y5Li4uIl19.<base64url-3309B-ML-DSA-65-sig>"
}
```

**Bucket JWS Protected Header:**

```json
{
  "alg": "ML-DSA-65",
  "typ": "shc2-hash-bucket+jwt",
  "kid": "b3J82yTuXmUggd51MUrt3YK0MbcnzGGfdzkcPCVC-s8"
}
```

**Bucket JWS Payload (`HashBucketPayload`):**

```json
{
  "iss": "https://lab.smarthealth.cards",
  "prefix": "a3f9",
  "iat": 1764900000,
  "exp": 1796436000,
  "hashes": [
    "a3f91c0e4b82d17a90f3c6e2b5841d7f9a2e0c4b6d8f1a3c5e7b9d0f2a4c6e80",
    "a3f984b27e11c509d2a4f6b8e0c2a4d6f8b0c2e4a6d8f0b2c4e6a8d0f2b4c6e8"
  ],
  "revoked": [
    "a3f90042f1e3d5c7b9a1032547698badcfe1023456789abcdef0123456789abc"
  ]
}
```

| Claim | Required | Meaning |
|---|---|---|
| `iss` | Yes | Issuer URL; must match the card envelope's `iss` after normalizing scheme and trailing slashes. |
| `prefix` | Yes | Lowercase hex prefix of this bucket; `digest_hex` must start with `prefix`. |
| `iat` | Yes | Bucket publication timestamp (Unix seconds). |
| `exp` | No | Optional expiration timestamp (Unix seconds); rejected if `now > exp`. |
| `hashes` | Yes | Sorted list of active 64-char lowercase hex card digests in this bucket. |
| `revoked` | No | Optional list of explicitly revoked 64-char lowercase hex card digests. |

### Verification & Revocation Mechanics

1. Parse the Mode E envelope (`parseEnvelope()`) and compute `digest_hex = hex(SHA-256("shc2-hash-v1\0" || salt || inner_card_body))`.
2. Fetch `<iss>/.well-known/shc2-hashes/<prefix>.json` and `<iss>/.well-known/jwks.json`.
3. Parse the compact JWS, verify `header.alg === "ML-DSA-65"`, resolve `header.kid` in the issuer's JWKS, and verify the `ML-DSA-65` signature over `ASCII(header_b64u + "." + payload_b64u)`.
4. Confirm `payload.iss` matches the card's `iss`, `payload.exp` (if set) is not in the past, and `digest_hex.startsWith(payload.prefix)`.
5. **Revocation check:** If `digest_hex` appears in `payload.revoked`, verification fails with `revoked: true` (even if still present in `hashes`). Otherwise, confirm `digest_hex` is present in `payload.hashes`. An issuer revokes a card either by moving its digest into `revoked` (giving verifiers an explicit revoked status) or by removing it from `hashes` and re-signing the bucket.

---

## 3. Mode F — Self-Hosted `application/shc2` Behind a SMART Health Link (Direct `U`-Flag + Manifest)

Mode F pairs an **unsigned** offline QR card (`0` extra outer-envelope bytes) with a `1A` embedded SMART Health Link whose encrypted payload holds a **self-hosted Mode D signed SHC2 card** (provisional media type `application/shc2`). That Mode D card carries the full remote record encoded by any SHC2 codec **and** sets `bind_kind = 0x01 || SHA-256(offline_preview_inner_body)`, cryptographically committing the issuer's `ML-DSA-65` signature to both the remote full record and the exact offline QR preview bytes.

### Why Self-Hosting `application/shc2`

- **No legacy wrapper ceremony:** Eliminates legacy SHC v1.x JWS / VC JSON envelopes and FHIR-version lock-in.
- **FHIR R4–R6 native & domain-codec native:** Remote payloads can use Codec #1 (`fhir-generic`, Zstd + 112 KiB dictionary) for arbitrary FHIR R4/R4B/R5/R6 Bundles, or any registered/SHA-256 domain codec (for example, `cgm-agp` for a 2.3 MB 14-day CGM trace, or `ips-full` for a longitudinal IPS).
- **One verifier, one decoder:** Offline `shc2:/b/` links and remote SHLink files share the exact same Mode D `ML-DSA-65` verifier (`verifyCardInline`) and `CODEC-ABI` WebAssembly decoder.
- **Smaller encrypted files:** Because the SHC2 card payload is already compressed by its codec, the outer SHL JWE skips redundant DEFLATE compression (`zip`).

Mode F uses three nested layers:

### Layer 1: Decoded `1A` SHLink Payload (`ShlPayload`)

A v0.2 codec's `shc_decode()` returns a `1A` decoded card envelope `{ "bundle"?: Bundle, "shlink": ShlPayload }`. The `shlink` object matches the SMART Health Links payload structure:

```json
{
  "url": "https://lab.smarthealth.cards/demo-shl/ips-polypharmacy-full.jwe",
  "key": "y4W0z1qR6xM9vB2kP8nT5cJ3hF7dL0sA1wE4uG6iK8o",
  "flag": "U",
  "exp": 1924905600,
  "label": "Full Longitudinal EHR IPS · 3-Year Labs, Echo/ECG Reports & Care Plan (ML-DSA-65 verified)"
}
```

| Field | Required | Meaning |
|---|---|---|
| `url` | Yes | HTTPS endpoint serving either a direct JWE (`flag` contains `"U"`) or a SMART Health Links manifest (`POST` with `{ recipient, passcode? }`). |
| `key` | Yes | 43-character unpadded base64url encoding of the 32-byte (256-bit) AES-256-GCM decryption key. |
| `flag` | No | SHL flags: `"U"` = direct single-file `GET` with `?recipient=<encoded>`; `"L"` = long-term; `"P"` = passcode required on manifest `POST`. |
| `exp` | No | Unix timestamp (seconds) after which the viewer must refuse to resolve the link. |
| `label` | No | Human-readable label describing the linked record. |
| `v` | No | Optional SHL version integer (default `1`). |

### Layer 2: SHL Transport — Direct Single-File (`flag: "U"`) vs. Manifest (`POST`)

Mode F works seamlessly with both standard SMART Health Link delivery modes (`encryptShlJwe()`, `decryptShlJwe()`, and `resolveShl()` in `src/shl.ts`):

#### Direct Single-File Mode (`flag: "U"`, Static-Hostable, Zero Server)

When `shlink.flag` contains `"U"`, the viewer issues `GET <url>?recipient=<encoded>` and receives a 5-part RFC 7516 compact JWE directly from static storage or a CDN:

```text
<protected_b64u>..<iv_b64u>.<ciphertext_b64u>.<tag_b64u>
```

The second segment (Encrypted Key) is empty because `alg` is `"dir"` (direct AES-256-GCM encryption with the 32-byte `shlink.key`).

**JWE Protected Header (`application/shc2`):**

```json
{
  "alg": "dir",
  "enc": "A256GCM",
  "cty": "application/shc2"
}
```

| Parameter | Value | Details |
|---|---|---|
| `alg` | `"dir"` | Direct use of the 32-byte shared key from `shlink.key`. |
| `enc` | `"A256GCM"` | AES-256-GCM with 96-bit (12-byte) IV, 128-bit (16-byte) authentication tag, and AAD = `ASCII(protected_b64u)`. |
| `cty` | `"application/shc2"` | Provisional media type identifying raw binary Mode D signed SHC2 card bytes. No redundant `zip: "DEF"` is applied because the SHC2 card is already compressed. *(For legacy `application/fhir+json` entries, `zip: "DEF"` remains supported on decrypt.)* |

#### Manifest Mode (`POST <url>`, Dynamic Servers, Passcodes `P`, Long-Term `L`, Multi-Card & Legacy Bridge)

When `shlink.flag` does not include `"U"`, the viewer sends `POST <url>` with JSON body `{ "recipient": "<viewer>", "passcode"?: "<passcode>" }` and receives a standard SHL manifest:

```json
{
  "files": [
    {
      "contentType": "application/shc2",
      "location": "https://lab.smarthealth.cards/demo-shl/ips-polypharmacy-full.jwe"
    },
    {
      "contentType": "application/fhir+json",
      "location": "https://lab.smarthealth.cards/demo-shl/ips-polypharmacy-full.fhir.jwe"
    }
  ]
}
```

- Each entry in `files[]` carries either a `location` URL (fetched via `GET` to retrieve the compact JWE) or an inline `embedded` compact JWE string.
- **Multi-card & preference rules:** SHC2-aware viewers prefer `application/shc2` entries and support manifests containing multiple `application/shc2` cards (for example, a longitudinal IPS alongside a 14-day CGM card).
- **Legacy SHLink v1.0 fallback:** Issuers can optionally include a sibling `{ "contentType": "application/fhir+json", "location": ... }` entry in the same manifest so legacy SHLink v1.0 viewers fall back seamlessly to plain FHIR JSON while SHC2-aware viewers verify and decode the `application/shc2` card.

### Layer 3: Decrypted `application/shc2` Payload (Mode D Signed Card)

Decrypting the `application/shc2` JWE plaintext yields raw binary bytes of a **Mode D (`0x80 0x00 0x02`)** signed SHC2 card (see Section 4) with `bind_kind = 0x01`:

```text
0x80 0x00 0x02
|| alg_id (0x01 = ML-DSA-65)
|| key_ref (0x00 || iss_len || iss_utf8 || kid_prefix(8 B)  OR  0x01 || hint(8 B))
|| 0x01 || preview_sha256 (32 B)         // binds_sha256 = SHA-256(offline_preview_inner_body)
|| sig_len (LEB128) || sig (3,309 B)     // ML-DSA-65 over "shc2-sig-v1\0" || alg_id || key_ref_bytes || bind_bytes || remote_inner_card_body
|| remote_inner_card_body                // Any SHC2 codec (e.g. 0x01 fhir-generic, cgm-agp, ips-full, ...)
|| check (2 B)
```

### Step-by-Step Verification Flow (`binds_sha256` Cross-Binding)

1. **Preserve offline preview `inner_card_body`:** When parsing the scanned QR card with `parseEnvelope(qrCardBytes)`, retain `envelope.inner.rawBody` — the exact `codec_ref || codec_input` bytes (excluding the outer 2-byte SHA-256 check and any Layer 2 envelope).
2. **Compute expected binding digest:**
   ```text
   expected_preview_sha256 = SHA-256(offline_preview_inner_body)   // 32 raw bytes
   ```
3. **Resolve and decrypt the SHL:** Check `shlink.exp`, decode `keyBytes = b64uDecode(shlink.key)` (must be 32 bytes), resolve the link via `resolveShl()` (Direct `GET` when `flag` includes `"U"`, or Manifest `POST` preferring `application/shc2` entries), and decrypt AES-256-GCM with `AAD = ASCII(protected_b64u)`.
4. **Verify Mode D `ML-DSA-65` signature before decoding:** Pass the decrypted `application/shc2` bytes to `verifyCardInline()`: verify the outer 2-byte check, resolve the issuer's `AKP` (`alg: "ML-DSA-65"`) key from `<iss>/.well-known/jwks.json` (or local trust store), and verify the 3,309-byte `ML-DSA-65` signature over `"shc2-sig-v1\0" || alg_id || key_ref_bytes || bind_bytes || remote_inner_card_body`.
5. **Confirm `binds_sha256` equality:** Verify that the Mode D envelope carries `bind_kind === 0x01` and that its 32-byte `preview_sha256` (`binds_sha256`) equals `expected_preview_sha256`. If missing or mismatched, binding verification fails: the remote signed card was not issued for this offline QR preview.
6. **Decode the remote card:** Only after both signature verification and `binds_sha256` binding pass, execute the remote card's `CODEC-ABI` WebAssembly decoder on `remote_inner_card_body` to obtain the full FHIR Bundle.

---

## 4. Mode D (`0x80 0x00 0x02`) — Inline Agile Signature (`shc2:/b/` Links & Remote `application/shc2` Files)

Mode D carries the complete cryptographic signature inside the card envelope itself, enabling **verify-before-decode** isolation for both:
- **Offline `shc2:/b/` links** (100% offline verification once the issuer's public key is cached or pre-provisioned, typically with `bind_kind = 0x00`), and
- **Self-hosted remote `application/shc2` files** delivered behind a SMART Health Link in Mode F (typically with `bind_kind = 0x01 || preview_sha256(32 B)` to bind an offline QR preview).

### Binary Wire Layout

```text
0x80 0x00 0x02
|| alg_id (1 B)                // 0x01 = ML-DSA-65
|| key_ref                     // 0x00 || iss_len(1 B) || iss_utf8 || kid_prefix(8 B)  OR  0x01 || hint(8 B)
|| bind_kind (1 B)             // 0x00 = standalone (0 B)
                               // 0x01 || preview_sha256(32 B) = binds offline QR preview inner_card_body
|| sig_len (LEB128)
|| sig (sig_len B)             // 3,309 B FIPS 204 ML-DSA-65 over:
                               //   "shc2-sig-v1\0" || alg_id || key_ref_bytes || bind_bytes || inner_card_body
|| inner_card_body             // Any SHC2 codec (e.g. 0x01 fhir-generic, cgm-agp, ips-full, etc.)
|| check (2 B)
```

| Field | Size | Encoding |
|---|---:|---|
| Sentinel + Tag | 3 B | Fixed bytes `0x80 0x00 0x02` (`AUTH_TAG_INLINE_SIG`). |
| `alg_id` | 1 B | Registered signature algorithm identifier (`AUTH_ALG` in `src/card.ts`). |
| `key_ref` | 9 B or `10 + iss_len` B | Identifies the signing key (see below). |
| `bind_bytes` | 1 B or 33 B | 1-byte `bind_kind` tag (`0x00` standalone, or `0x01` followed by 32-byte `preview_sha256`; see below). |
| `sig_len` | LEB128 (1–8 B) | Canonical unsigned LEB128 length of `sig` in bytes (`3309` = `0xED 0x19` for `ML-DSA-65`). |
| `sig` | `sig_len` B | Raw signature bytes (`3,309` bytes for FIPS 204 `ML-DSA-65`). |
| `inner_card_body` | `1+ B` | Standard Layer 1 `codec_ref || codec_input` (any SHC2 codec). |
| `check` | 2 B | First 2 bytes of `SHA-256` over all preceding bytes. |

### Algorithm Identifiers (`alg_id`)

| `alg_id` | Constant (`AUTH_ALG`) | Algorithm | Signature Size | Public Key Size | Status |
|---:|---|---|---:|---:|---|
| `1` | `ML_DSA_65` | FIPS 204 `ML-DSA-65` (empty context) | `3,309 B` | `1,952 B` | Active default |
| `2` | `ES256` | ECDSA P-256 / SHA-256 | `64 B` | `64 B` | Reserved |
| `3` | `ED25519` | Ed25519 | `64 B` | `32 B` | Reserved |

### Key Reference (`key_ref`) Variants

`key_ref` starts with a 1-byte tag (`encodeKeyRef()` / `decodeKeyRef()` in `src/card.ts`):

- **`0x00` — `iss-kid` (online-discoverable or cached issuer key):**
  ```text
  0x00 || iss_len(1 B) || iss_utf8(iss_len B, implicit https://) || kid_prefix(8 B)
  ```
  `kid_prefix` is computed by `kidPrefix8(kid)` (`src/auth.ts`): the first 8 bytes of `b64uDecode(kid)` when `kid` is a base64url string of at least 11 characters (such as an RFC 9964 thumbprint — e.g., `6f727cdb24ee5e65` for `b3J82yTuXmUggd51MUrt3YK0MbcnzGGfdzkcPCVC-s8`), or `SHA-256(UTF-8(kid))[0..8]` otherwise.
- **`0x01` — `key-hint` (compact air-gapped trust-store lookup):**
  ```text
  0x01 || hint(8 B)
  ```
  `hint` is `SHA-256(raw_public_key_bytes)[0..8]` (`keyHint8()` in `src/auth.ts`), matching against a locally provisioned JWKS or trust list without transmitting an issuer URL.

### Preview Binding (`bind_kind` / `bind_bytes`)

`bind_bytes` starts with a 1-byte `bind_kind` tag:

- **`0x00` — Standalone (`1 B` total):** `0x00` with no trailing digest. Used for standalone `shc2:/b/` signed links or remote `application/shc2` files not tied to an offline preview card.
- **`0x01` — Preview-bound (`33 B` total):** `0x01 || preview_sha256(32 B)`, where `preview_sha256 = SHA-256(offline_preview_inner_body)`. Used in Mode F so the issuer's signature over the remote `application/shc2` card also authenticates the exact offline QR card carrying the SMART Health Link.
- **`0x02..0xFF`:** Reserved; rejected by v0.2 hosts as unsupported.

### Domain-Separated Signing Input

Both signer and verifier construct the exact message passed to `ML-DSA-65` (`buildInlineSigInput()` in `src/card.ts`):

```text
sig_input = "shc2-sig-v1\0" || alg_id(1 B) || key_ref_bytes || bind_bytes || inner_card_body
```

Where:
- `"shc2-sig-v1\0"` is the 12-byte ASCII prefix `73 68 63 32 2d 73 69 67 2d 76 31 00`.
- `key_ref_bytes` is the exact serialized `key_ref` slice from the wire (including its `0x00` or `0x01` tag).
- `bind_bytes` is the exact serialized binding slice from the wire (`0x00`, or `0x01 || preview_sha256(32 B)`), binding algorithm choice, issuer/key identity, and any offline preview commitment into the signature.

### Transport (`shc2:/b/` Link Form & `application/shc2` SHL Files) & Verify-Before-Decode

Because a 3,309-byte `ML-DSA-65` signature exceeds single-symbol QR Version 40-L capacity (2,953 bytes), Mode D `ML-DSA-65` cards are carried in either of two transports:

1. **Offline link form (`toLinkText()` in `src/transport.ts`):** compact unpadded base64url for pasting, messaging, or air-gapped transfer:
   ```text
   https://lab.smarthealth.cards/#shc2:/b/<base64url(card_bytes)>
   ```
2. **Remote SHLink payload (Mode F):** raw binary Mode D card bytes encrypted inside a compact SHL JWE with `"cty": "application/shc2"` (Section 3).

**Verify-before-decode security invariant:** A host MUST verify the outer 2-byte check, resolve the public key, and verify the Mode D signature over `sig_input` (using native WebCrypto or the policy-pinned 14 KB `verify/ml-dsa-65.wasm`) **before** fetching, compiling, or invoking any codec WASM module on `inner_card_body`. If signature verification fails or cannot initialize, the host refuses the card and never executes the codec.

---

## 5. Combining Mode E + Mode F (Authenticated SHLink-Only)

Because Layer 2 envelopes wrap any `inner_card_body` without inspecting its contents, **Mode E** and **Mode F** compose cleanly on a zero-PHI `1A` SHLink-only card (for example, Codec #1 `fhir-generic` with `flags = 0x02` carrying only `{ "shlink": { url, key, flag, exp, label } }`):

```text
Outer Mode E envelope:
  0x80 0x00 0x01 || iss_len || iss_utf8 || salt(16 B) || inner_card_body || check(2 B)
                                                         └─ Codec #1 (0x01) + bit-packed 1A SHLink
```

### Verification Flow

1. **Pre-fetch authentication (Mode E):** Before making any request to `shlink.url`, the viewer verifies the outer 2-byte check, computes `SHA-256("shc2-hash-v1\0" || salt || inner_card_body)`, fetches `<iss>/.well-known/shc2-hashes/<4-hex>.json` + `<iss>/.well-known/jwks.json`, and verifies the bucket's `ML-DSA-65` signature and revocation status.
2. **Decode the authenticated link:** Only after Mode E confirms the card was issued (and not revoked) does the viewer decode `inner_card_body` to obtain `shlink.url` and `shlink.key`. Both the endpoint URL and the 256-bit AES decryption key are now issuer-authenticated.
3. **Fetch, decrypt, verify, and cross-bind (Mode F):** The viewer fetches the encrypted JWE from `shlink.url` (Direct `U`-flag `GET` or Manifest `POST`), decrypts the remote `application/shc2` Mode D card with `shlink.key`, verifies its `ML-DSA-65` signature via `verifyCardInline()`, checks `binds_sha256 === SHA-256(inner_card_body)`, and decodes the remote `inner_card_body` via `CODEC-ABI`.

This gives a compact phone-scannable QR code (for example, Version 10-L) with **zero inline PHI**, issuer verification before touching an untrusted URL, and instant revocation via the static hash bucket.

---

## 6. Issuer Public Keys (`/.well-known/jwks.json`, RFC 9964 `AKP`) & `VERIFY-ABI v0.1`

### Issuer JWKS (`/.well-known/jwks.json`)

Issuers publish FIPS 204 `ML-DSA-65` public keys at `<iss>/.well-known/jwks.json` using the RFC 9964 Algorithm Key Pair (`kty: "AKP"`) JWK format (`exportAkpJwk()` and `jwkThumbprint()` in `src/auth.ts`):

```json
{
  "keys": [
    {
      "kty": "AKP",
      "alg": "ML-DSA-65",
      "use": "sig",
      "kid": "b3J82yTuXmUggd51MUrt3YK0MbcnzGGfdzkcPCVC-s8",
      "pub": "N7Q9M4FsoN2e5q5nmbSb2UJptHmwdBde..."
    }
  ]
}
```

- `kty`: `"AKP"` (RFC 9964 Algorithm Key Pair).
- `alg`: `"ML-DSA-65"` (FIPS 204 ML-DSA-65).
- `pub`: unpadded base64url encoding of the raw 1,952-byte FIPS 204 public key (`ML_DSA_65_PK_BYTES = 1952`, 2,603 base64url characters).
- `kid`: RFC 7638 / RFC 9964 canonical JWK SHA-256 thumbprint — `base64url(SHA-256(canonical_json))` where `canonical_json` serializes the three required members in exact lexicographical key order with no whitespace:
  ```json
  {"alg":"ML-DSA-65","kty":"AKP","pub":"<pub>"}
  ```
- All `ML-DSA-65` signatures in Modes D, E, and F use FIPS 204 pure ML-DSA-65 with an empty context string (`ctx = ""`).

### Verifier Interface: `VERIFY-ABI v0.1`

Because native WebCrypto `ML-DSA-65` is not yet available in all browsers, `verify/verifier.ts` tries native `crypto.subtle.verify({ name: "ML-DSA-65" }, ...)` first (importing via `"raw-public"` with `"jwk"` fallback) and falls back transparently to a policy-pinned, `#![no_std]` Rust WebAssembly verifier (`verify/ml-dsa-65.wasm`, 14,313 bytes).

| Property | Value |
|---|---|
| Module path | `verify/ml-dsa-65.wasm` |
| Pinned SHA-256 (`ML_DSA_65_WASM_SHA256`) | `66bde220bd708bdaadaa94b00fdd19e9f2dc9a20bf6781359e68af2e7974f826` |
| Imports | `0` (verified by `auditWasm(..., { mode: "verifier", maxMemoryPages: 1024 })` and `WebAssembly.Module.imports(module).length === 0`) |
| Floating-point / SIMD / threads / start section | `0` (strictly integer-only deterministic WASM) |
| Declared linear memory maximum | `128` pages (8 MiB) |
| Instance lifecycle | Fresh `WebAssembly.instantiate(module, {})` per verification call (zero state shared across calls) |

**Required Exports (exactly 3):**

| Export | Signature | Meaning |
|---|---|---|
| `memory` | linear memory | Declared maximum (`<= 1024` pages allowed by host audit; 128 pages in `verify/ml-dsa-65.wasm`). |
| `shc_alloc` | `(len: i32) -> i32` | Bump-allocates `len` 8-byte-aligned writable bytes, returning the pointer or `0` on failure. |
| `shc_verify` | `(pk_ptr: i32, pk_len: i32, msg_ptr: i32, msg_len: i32, sig_ptr: i32, sig_len: i32) -> i32` | Verifies FIPS 204 `ML-DSA-65` (`ctx = ""`). Returns `0` (`VALID`), `1` (`INVALID`), or `2` (`MALFORMED`). |

**Host execution sequence (`verifyMlDsa65WasmStatus()` in `verify/verifier.ts`):**

1. Hash the WASM bytes with SHA-256 and confirm exact equality with `ML_DSA_65_WASM_SHA256` before compiling.
2. Run static `auditWasm(wasmBytes, { mode: "verifier", maxMemoryPages: 1024 })` and verify zero imports.
3. Instantiate fresh with `{}` imports, allocate and copy `publicKeyBytes` (1,952 B), `message`, and `signature` (3,309 B) via `shc_alloc`.
4. Invoke `shc_verify(pkPtr, pkLen, msgPtr, msgLen, sigPtr, sigLen)` and accept only status `0` (`VALID`).
