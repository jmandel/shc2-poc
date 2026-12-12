# Issuer Authentication, Keys, and `VERIFY-ABI v0.1`

Standing: Normative

This specification defines issuer authentication for cards: post-quantum hash-listed cards (`ML-DSA-65`), signed cards (`ML-DSA-65` post-quantum default and `ES384` classical transitional inline-QR option), algorithm agility, mixed issuer JWKS (`kty: "AKP"` per RFC 9964 and `kty: "EC"` per RFC 7517), and the policy-pinned `VERIFY-ABI v0.1` WebAssembly verifier fallback. Reference implementation: [`src/card.ts`](../src/card.ts), [`src/auth.ts`](../src/auth.ts), and [`verify/verifier.ts`](../verify/verifier.ts).

## 1. Orthogonality to codecs

Authentication is optional for Bundles, Health Links and combinations. Requiring evidence for a particular use is a reader decision. Every authentication wrapper operates on the exact `card_body` (`codec_ref || codec_input`, excluding the trailing 2-byte check). Codecs never see signatures, salts, issuer domains, or keys. Authentication checks ALWAYS run **before** any codec WebAssembly module executes ([`spec/reader.md`](reader.md#1-fixed-check-order)).

## 2. Hash-listed cards (`0x80 0x00 0x01`)

A hash-listed card adds issuer authentication and signed revocation updates to a QR-sized card (`20 + len(iss_utf8)` bytes of wrapper overhead) using static, CDN-cacheable signed hash buckets.

### 2.1 Wire layout

```text
0x80 0x00 0x01 || iss_len(1 B) || iss_utf8(1..255 B) || salt(16 B) || card_body || check(2 B)
```

| Field | Size | Encoding |
|---|---:|---|
| Sentinel + Tag | 3 B | Fixed `0x80 0x00 0x01` (`ENVELOPE_HASH_LISTED`). |
| `iss_len` | 1 B | Unsigned integer `1..255`. |
| `iss_utf8` | `1..255 B` | Issuer host/path with `https://` and trailing `/` stripped ([`spec/card.md`](card.md#6-issuer-string-encoding-iss_utf8)). |
| `salt` | 16 B | 128-bit cryptographically random per-card salt. |
| `card_body` | `1+ B` | Standard `codec_ref || codec_input`. |
| `check` | 2 B | First 2 bytes of `SHA-256` over all preceding bytes. |

### 2.2 Domain-separated salted digest

Both issuer and reader compute:

```text
digest = SHA-256("shc2-hash-v1\0" || salt(16 B) || card_body)
```

- `"shc2-hash-v1\0"` is the 13-byte ASCII prefix `73 68 63 32 2d 68 61 73 68 2d 76 31 00`.
- `digest_hex` is the 64-character lowercase hexadecimal encoding of `digest`.

### 2.3 Bucket URL & prefix length

The issuer partitions active card digests into static files indexed by a lowercase hexadecimal prefix of `digest_hex`:

```text
https://<iss>/.well-known/shc2-hashes/<prefix>.json
```

Readers MUST choose one layout before contacting the issuer. The choice comes from local configuration for that issuer, independent of the card. The reference API assumes four digits unless configured otherwise. A failed request MUST NOT cause a probe with a different prefix length. See the [privacy estimates](../docs/security.md#4-what-a-list-lookup-reveals).

| Configured digits | Filename | Signed `prefix` claim |
| --- | --- | --- |
| 0 | `all.json` | empty string |
| 2 | first two hex digits plus `.json` | first two digits |
| 4 | first four hex digits plus `.json` | first four digits |

### 2.4 Signed bucket file format

Each bucket file is a UTF-8 JSON object `{ "jws": "<compact-jws>" }` (readers also accept a bare compact JWS string).

**Required JWS protected header:**

```json
{
  "alg": "ML-DSA-65",
  "typ": "shc2-hash-bucket+jwt",
  "kid": "<issuer-key-id>"
}
```

- **`alg` and `allowedBucketAlgs` policy:** Readers enforce a configurable `allowedBucketAlgs` policy defaulting to post-quantum-only `["ML-DSA-65"]` and extensible to future post-quantum JWS algorithms (such as `"ML-DSA-87"` or `"SLH-DSA-*"`). Hash-listed buckets are server-hosted and remain strictly post-quantum (`ES384` and other classical algorithms MUST NOT be accepted for hash-list bucket JWSs). If a bucket JWS carries an unknown or policy-disallowed `alg`, verification MUST stop and return `status: "unsupported-alg"` (caution state; see [`spec/reader.md`](reader.md#2-trust-states-and-label-wording)) — **not** loud forgery (`bad-list-sig`).
- `typ` MUST be `"shc2-hash-bucket+jwt"` (`HASH_BUCKET_JWS_TYP`). Missing or mismatched `typ` MUST fail verification (`bad-list-sig`).
- `kid` selects the signing key from `<iss>/.well-known/jwks.json` among eligible signing keys (ignoring JWKs where `use` is present and `!== "sig"`, or where `key_ops` is present and does not contain `"verify"`). If `kid` is omitted, it is accepted only when the JWKS contains exactly one eligible `AKP` key matching `alg`.

**Bucket JWS payload (`HashBucketPayload`):**

| Claim | Type | Required | Verification rule |
|---|---|---|---|
| `iss` | `string` | **Yes** | Non-empty string; MUST match the card wrapper's `iss` after stripping leading `https://` and trailing `/`. |
| `prefix` | `string` | **Yes** | Zero, two or four hexadecimal digits. MUST match the requested bucket prefix (case-insensitively) AND `digest_hex` MUST start with `prefix.toLowerCase()`. |
| `iat` | `integer` | **Yes** | Integer Unix timestamp (seconds) no later than the verification time. |
| `hashes` | `string[]` | **Yes** | Array of active 64-character lowercase hex card digests in this bucket. |
| `exp` | `number` | No | Optional finite Unix timestamp (seconds); if present and `now >= exp`, verification MUST fail (`bad-list-sig`, `expired: true`). |
| `revoked` | `string[]` | No | Optional array of explicitly revoked 64-character lowercase hex card digests. |

### 2.5 Verification & revocation rules

1. Compute `digest_hex = hex(SHA-256("shc2-hash-v1\0" || salt || card_body))`.
2. If the caller supplies a pre-fetched or pinned JWKS along with `jwksIssuer`, verify `jwksIssuer` matches the card's `iss` (normalized); reject on mismatch.
3. Use preloaded evidence if available. Before sending a request, apply reader policy to the issuer URL, disclosure and list age. If permitted, fetch the selected file and any missing public keys from `https://<iss>/.well-known/jwks.json` without redirects, credentials or referrer. Recheck signatures, times and membership on cached evidence. Report the snapshot time. Only a trusted issuer key and sufficiently recent evidence can meet a deployment’s authentication policy. Network failures or non-404 HTTP errors yield `unreachable`; HTTP `404` yields `not-listed`.
4. Parse the compact JWS protected header and enforce the `allowedBucketAlgs` policy (Section 2.4). Then verify `typ === "shc2-hash-bucket+jwt"` and the post-quantum JWS signature over `ASCII(header_b64u + "." + payload_b64u)` using the matched eligible `AKP` public key.
5. Validate required claims (`iss`, `prefix`, `iat`, `hashes`), `iss` match, `prefix` match, and optional `exp`. Failure of `typ`, signature verification, or claim validation yields `bad-list-sig`.
6. **Revocation check (takes precedence over `hashes`):** If `digest_hex` appears in `payload.revoked`, verification MUST fail with status `revoked` even if `digest_hex` also appears in `hashes`.
7. **Membership check:** If `digest_hex` is not present in `payload.hashes`, verification MUST fail with status `not-listed`. Otherwise, verification succeeds (`ok`).

An issuer revokes a card either by adding its `digest_hex` to `revoked` (producing an explicit `"Revoked by issuer <iss>"` status) or by removing it from `hashes` and re-signing the bucket (producing `"Issuer <iss> does not list this card"`).

## 3. Signed cards (`0x80 0x00 0x02`)

A signed card carries an inline issuer signature and an optional cryptographic binding to another card's body.

### 3.1 Wire layout

```text
0x80 0x00 0x02
|| alg_id (1 B)
|| key_ref (9 B  OR  10 + iss_len B)
|| bind_bytes (1 B  OR  33 B)
|| sig_len (canonical ULEB128, >= 1)
|| sig (sig_len B)
|| card_body (1+ B)
|| check (2 B)
```

### 3.2 Algorithm agility (`alg_id`)

| `alg_id` | Constant (`AUTH_ALG`) | Algorithm | Signature size | Public key size | Status |
|---:|---|---|---:|---:|---|
| `0` | — | Unassigned | — | — | Reserved |
| `1` | `ML_DSA_65` | FIPS 204 `ML-DSA-65` (`ctx = ""`) | `3,309 B` | `1,952 B` | Active default (post-quantum) |
| `2` | `ES256` | ECDSA P-256 / SHA-256 | `64 B` | `65 B` | Reserved |
| `3` | `ED25519` | Ed25519 | `64 B` | `32 B` | Reserved |
| `4` | `ES384` | ECDSA P-384 / SHA-384 | `96 B (raw r \|\| s)` | `97 B SEC1 (EC P-384 JWK)` | Active (classical transitional, fits inline in QR) |
| `5..255` | — | Future algorithms | variable (`sig_len`) | — | Unassigned |

The 1-byte `alg_id` and variable-length `sig_len` provide wire-level algorithm agility without changing wrapper framing:

- **Post-quantum default (`alg_id = 1`, `ML-DSA-65`):** Because `ML-DSA-65` signatures (3,309 B) exceed single-symbol QR Version 40-L capacity (2,910 B bare / 2,879 B viewer-prefixed), `ML-DSA-65` signed cards travel over link text (`shc2:/b/`) or as `application/shc2` linked records. Hash-listed buckets (`0x80 0x00 0x01`) also remain strictly `ML-DSA-65`.
- **Classical transitional inline-QR option (`alg_id = 4`, `ES384`)** uses ECDSA over P-384 with SHA-384. Readers MUST reject any signature other than 96 bytes (IEEE P1363 `r || s`) as `bad-sig` and MUST distinguish it from post-quantum authentication. Under [NIST IR 8547 §4.1.1, Table 2](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf#page=22), ECDSA at this strength is deprecated after 2030 and disallowed after 2035. Deployments targeting this schedule should migrate before deprecation. The wire identifier does not confer approval.
- **Reader algorithm policies (`allowedAlgs` & `allowedLinkedAlgs`):**
  - For QR-sized / standalone inline signed cards, verifiers accept `[1, 4]` (`[AUTH_ALG.ML_DSA_65, AUTH_ALG.ES384]`) by default; strict post-quantum-only readers MAY restrict `allowedAlgs` to `[AUTH_ALG.ML_DSA_65]`.
  - For **linked `application/shc2` records** (which have no QR size constraint), readers SHOULD default to a post-quantum-only policy (`allowedLinkedAlgs: [AUTH_ALG.ML_DSA_65]`).
  - Any signed card whose `alg_id` is unknown or excluded by the applicable policy MUST return `status: "unsupported-alg"` (caution state; see [`spec/reader.md`](reader.md#2-trust-states-and-label-wording)).

### 3.3 Key reference (`key_ref`), key filtering & multi-candidate lookup

`key_ref` starts with a 1-byte kind tag. When resolving a `key_ref` from a JWKS, verifiers MUST filter candidate JWKs by both **signing usage** and **`alg_id` key type**:

- **JWK `use` / `key_ops` filtering:** Ignore any JWK where `use` is present and `!== "sig"`, or where `key_ops` is present and does not contain `"verify"`.
- **Strict `alg_id` key-type filtering:**
  - `alg_id = 1` (`ML-DSA-65`): match ONLY `kty === "AKP"` and `alg === "ML-DSA-65"`.
  - `alg_id = 4` (`ES384`): match ONLY `kty === "EC"`, `crv === "P-384"`, and (`alg` omitted or `alg === "ES384"`).

1. **`0x00` (`iss-kid`):**
   ```text
   0x00 || iss_len(1 B) || iss_utf8(1..255 B) || kid_prefix(8 B)
   ```
   - `kidPrefix8(kid)`: unconditionally **`SHA-256(UTF-8(kid))[0..8]`** (the first 8 bytes of the SHA-256 digest of the UTF-8 `kid` string). Hashing unconditionally is collision-resistant and uniform across all `kid` formats — short human-readable names, UUIDs, RFC 7638/9964 SHA-256 thumbprints, and future SHA-384 thumbprints.
   - **Strict matching rule:** When matching an `iss-kid` reference against a JWKS, a verifier MUST match ONLY against `kidPrefix8(jwk.kid)` (or `kidPrefix8(jwkThumbprint(jwk))` when `jwk.kid` is absent) and MUST NOT fall back to matching `keyHint8(pub)`.
   - If the caller supplies a cached or pinned `jwks` with `jwksIssuer`, `jwksIssuer` MUST match `keyRef.iss` (normalized); a mismatch MUST fail with `key-not-found`.

2. **`0x01` (`key-hint`):**
   ```text
   0x01 || hint(8 B)
   ```
   - `hint` is `SHA-256(raw_public_key_bytes)[0..8]` (`keyHint8`), where `raw_public_key_bytes` is:
     - `ML-DSA-65`: the 1,952-byte FIPS 204 public key (`akpPubKeyFromJwk`).
     - `ES384`: the deterministic 97-byte uncompressed SEC1 point `0x04 || x(48 B) || y(48 B)` (`ecPubKeyBytesFromJwk`, requiring both `x` and `y` to decode to exactly 48 bytes).
   - **Strict matching rule:** When matching a `key-hint` reference against a local/supplied JWKS, a verifier MUST match ONLY against `keyHint8(raw_public_key_bytes)` and MUST NOT match against `jwk.kid`.

3. **`0x02..0xFF`:** Reserved; MUST be refused outright during envelope parsing.

**Multi-candidate lookup:** Because `kid_prefix` and `hint` are 8-byte (64-bit) identifiers, multiple eligible signing JWKs in a JWKS can theoretically share the same 8-byte prefix or hint. Verifiers MUST collect all matching eligible candidates (up to a bounded limit, e.g., 4 candidates) and attempt cryptographic verification against each candidate in order, succeeding on the first valid verification and returning `bad-sig` only if every matching candidate fails.

### 3.4 Card binding (`bind_kind` / `bind_bytes`)

- **`0x00` (`BIND_NONE`, 1 byte total):** Standalone signed card.
- **`0x01` (`BIND_TO_CARD`, 33 bytes total):** `0x01 || bound_card_sha256(32 B)`, where `bound_card_sha256 = SHA-256(bound_card_body)` commits the signature to the exact `card_body` of the card that linked to it ([`spec/linked-records.md`](linked-records.md#4-card-binding-binds_sha256)).
- **`0x02..0xFF`:** Reserved; MUST be refused outright during envelope parsing.

### 3.5 Domain-separated signing input

Both signer and verifier construct:

```text
sig_input = "shc2-sig-v1\0" || alg_id(1 B) || key_ref_bytes || bind_bytes || card_body
```

- `"shc2-sig-v1\0"` is the 12-byte ASCII prefix `73 68 63 32 2d 73 69 67 2d 76 31 00`.
- `key_ref_bytes` is the exact serialized `key_ref` bytes from the wire (including its tag byte).
- `bind_bytes` is the exact serialized binding bytes from the wire (`0x00`, or `0x01 || bound_card_sha256`).
- **Self-delimiting `sig_input` invariant (normative):** Every future `key_ref` tag (`0x02..0xFF`) and every future `bind_kind` tag (`0x02..0xFF`) MUST define a strictly self-delimiting wire encoding (either fixed-length or explicitly length-prefixed) so that `sig_input` concatenation remains strictly injective — no two distinct tuples `(alg_id, key_ref, bind, card_body)` can ever serialize to the same `sig_input` byte sequence.
- All `ML-DSA-65` signatures use FIPS 204 pure ML-DSA-65 with an empty context string (`ctx = ""`).
- All `ES384` signatures use ECDSA over NIST P-384 with SHA-384 over `sig_input`, encoded as a 96-byte raw IEEE P1363 concatenation `r(48 B) || s(48 B)` (big-endian unsigned integers, matching WebCrypto `crypto.subtle.sign` / `verify`).

## 4. Issuer public keys (`/.well-known/jwks.json`, mixed `AKP` & `EC`)

Issuers publish signing public keys at `<base>/.well-known/jwks.json` as an RFC 7517 JWK Set. An issuer that supports both post-quantum (`ML-DSA-65`) and classical transitional inline-QR (`ES384`) signing publishes both keys in the same JWKS:

```json
{
  "keys": [
    {
      "kty": "AKP",
      "alg": "ML-DSA-65",
      "use": "sig",
      "kid": "<RFC 9964 JWK SHA-256 thumbprint>",
      "pub": "<2,603-char unpadded base64url of 1,952-byte FIPS 204 public key>"
    },
    {
      "kty": "EC",
      "crv": "P-384",
      "alg": "ES384",
      "use": "sig",
      "kid": "<RFC 7638 JWK SHA-256 thumbprint>",
      "x": "<64-char unpadded base64url of 48-byte X coordinate>",
      "y": "<64-char unpadded base64url of 48-byte Y coordinate>"
    }
  ]
}
```

- **Post-quantum `ML-DSA-65` entry (`kty: "AKP"`, RFC 9964):**
  - `alg`: `"ML-DSA-65"`.
  - `pub`: unpadded base64url encoding of the raw 1,952-byte (`ML_DSA_65_PK_BYTES`) public key.
  - `kid`: defaults to the RFC 9964 canonical JWK SHA-256 thumbprint `base64url(SHA-256(UTF-8(canonical_json)))` over:
    ```json
    {"alg":"ML-DSA-65","kty":"AKP","pub":"<pub>"}
    ```
- **Classical transitional `ES384` entry (`kty: "EC"`, RFC 7517):**
  - `crv`: `"P-384"`, `alg`: `"ES384"` (recommended; verifiers also match P-384 `EC` entries when `alg` is omitted).
  - `x`, `y`: unpadded base64url encodings of the 48-byte big-endian affine coordinates (`ecPubKeyBytesFromJwk` packs them into the deterministic 97-byte uncompressed SEC1 key `0x04 || x(48 B) || y(48 B)` used by `key-hint`).
  - `kid`: defaults to the RFC 7638 canonical JWK SHA-256 thumbprint `base64url(SHA-256(UTF-8(canonical_json)))` over:
    ```json
    {"crv":"P-384","kty":"EC","x":"<x>","y":"<y>"}
    ```

## 5. Verifier interface (`VERIFY-ABI v0.1`)

When a runtime lacks native WebCrypto `ML-DSA-65` support, hosts fall back transparently to a policy-pinned, zero-import, integer-only WebAssembly verifier implementing `VERIFY-ABI v0.1` ([`verify/verifier.ts`](../verify/verifier.ts)).

### 5.1 Reference module identity

| Property | Value |
|---|---|
| Module path | `verify/ml-dsa-65.wasm` (`13,119` bytes) |
| Pinned SHA-256 (`ML_DSA_65_WASM_SHA256`) | `24decb431a363f88264573f8862ce4589baa765a815bea32c9bbf54e06b60914` |
| Imports / Start section / SIMD / Threads | `0` (passes `auditWasm(..., { mode: "verifier" })`; `ml-dsa-65.wasm` is also integer-only) |
| Declared linear memory maximum | `128` pages (`8 MiB`; no protocol ceiling — hosts may optionally enforce a finite `maxMemoryPages` host policy such as `256` pages = `16 MiB`) |

### 5.2 Required exports (exact set of 3)

| Export | Kind | Signature | Meaning |
|---|---|---|---|
| `memory` | Memory (2) | linear memory | Single unshared 32-bit linear memory (declared maximum optional at the protocol level; enforced by host policy if configured). |
| `shc_alloc` | Function (0) | `(len: i32) -> i32` | Allocates `len` writable bytes (8-byte aligned) and returns the pointer, or `0` on failure. |
| `shc_verify` | Function (0) | `(pk_ptr: i32, pk_len: i32, msg_ptr: i32, msg_len: i32, sig_ptr: i32, sig_len: i32) -> i32` | Verifies FIPS 204 `ML-DSA-65` (`ctx = ""`). |

### 5.3 Status codes & host sequence

| Return value | Name | Meaning |
|---:|---|---|
| `0` | `VALID` | Cryptographic signature verified. |
| `1` | `INVALID` | Signature did not verify. |
| `2` | `MALFORMED` | Public key or signature length/encoding is malformed (any return value outside `{0, 1, 2}` is also treated as `MALFORMED`). |

Host execution sequence:

1. Try native `crypto.subtle.verify({ name: "ML-DSA-65" }, ...)` first (importing via `"raw-public"` with `"jwk"` fallback).
2. If native support is unavailable (or WASM is explicitly requested), hash the verifier WASM bytes with SHA-256 and confirm exact equality with the host's pinned digest (`ML_DSA_65_WASM_SHA256`) BEFORE compiling.
3. Run static `auditWasm(wasmBytes, { mode: "verifier" })` and confirm zero imports.
4. Instantiate a **fresh instance** with `{}` imports for every verification call (zero state shared across calls).
5. Allocate and copy `pk`, `msg`, and `sig` via `shc_alloc`, checking non-zero pointers and bounds, then invoke `shc_verify`. Accept ONLY return status `0` (`VALID`).

## 6. Cryptographic agility & migration playbooks

### 6.1 Inline post-quantum & composite signatures (`alg_id 5+`)

Because `0x80 0x00 0x02` carries an explicit 1-byte `alg_id` and canonical ULEB128 `sig_len`, new signature schemes deploy without changing card framing:

- **Compact inline-QR post-quantum (`FN-DSA-512` / FIPS 206):** `FN-DSA-512` produces ~666-byte signatures that fit comfortably inside a single QR code. Although *signing* uses floating-point Gaussian sampling, `FN-DSA-512` **verification** is 100% pure integer arithmetic (NTT mod `12289`, SHAKE-256, and integer norm checks), so a `VERIFY-ABI v0.1` WASM verifier stays compact and integer-only while passing `auditWasm(..., { mode: "verifier" })` with zero imports, SIMD, or threads.
- **Higher-security & stateless hash-based PQ (`ML-DSA-87`, `SLH-DSA`):** Assigned distinct `alg_id` values (and corresponding JWS `alg` names in `allowedBucketAlgs` for hash-list buckets) for higher security margins or hash-only conservative assumptions.
- **Composite PQ + classical signatures:** Represented as a single `kty: "AKP"` JWK with a dedicated composite `alg` (carrying the concatenated public key in `pub`) and a single `alg_id` (carrying the concatenated signature in `sig`), requiring zero changes to `key_ref` or wrapper framing.

### 6.2 Hash-list wrapper v2 (`0x80 0x00 0x03`)

If the salted card digest for hash-listed cards ever needs to migrate off SHA-256 (for example, to `SHA-384` or `SHA3-256`), a future protocol revision assigns wrapper tag `0x80 0x00 0x03` with domain separator `"shc2-hash-v2\0"`, keeping `0x80 0x00 0x01` (`"shc2-hash-v1\0"`) immutable. Issuers can dual-publish v1 and v2 hash buckets during transition, and readers dispatch unambiguously on the 1-byte wrapper tag.

### 6.3 Host-local `VERIFY-ABI` verifier policy table

Hosts configure WebAssembly verifiers exclusively through a local policy table mapping:

```text
alg_id -> { wasmUrl, sha256, sha384? }
```

Verifier modules MUST NEVER be fetched from untrusted URLs carried in a card. Adding a new `alg_id` or rotating a verifier build requires only updating the host's pinned policy entry; every verifier implements the same 3-export `VERIFY-ABI v0.1` (`memory`, `shc_alloc`, `shc_verify`), passes `auditWasm(..., { mode: "verifier" })` (zero imports, no SIMD/threads/table bulk-memory ops; hosts may additionally enforce a finite `maxMemoryPages` policy), and is verified against every configured digest pin (`sha256` and optional `sha384`) before compilation.

## 7. Test vectors

Executable test vectors for hash-listed cards, standalone signed cards, card-bound signed cards, `iss-kid`, `key-hint`, and a cryptographically checked `ES384` inline QR signed card live in [`spec/vectors/auth.json`](vectors/auth.json).
