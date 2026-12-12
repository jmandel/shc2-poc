# Security and Privacy Model

Standing: Explanation

Threat model, sandbox boundaries, cryptographic trade-offs, and privacy properties of this architecture. Normative rules live in [`spec/codec-abi.md`](../spec/codec-abi.md), [`spec/auth.md`](../spec/auth.md), [`spec/linked-records.md`](../spec/linked-records.md), and [`spec/reader.md`](../spec/reader.md).

## 1. The sandbox is the safety boundary — not the signature

A common mistake in credential systems is treating a cryptographic signature as a firewall against malformed or malicious parser inputs. Here, unsigned cards are a first-class use case (patient-reported sharing without issuer infrastructure), and even signed cards may fail verification when tampered with, expired, or offline.

Therefore, **the defense against hostile bytes is the codec sandbox**, not the signature:

- **Static WASM audit before compilation:** Every codec module is verified for protocol sandbox invariants — zero imports, no start section, no exception tags, WebAssembly 1.0 numeric value types and opcodes only (plus sign-extension, saturating float-to-int truncations, and memory-only bulk ops; no SIMD, no threads, no reference types or table bulk-memory ops), allowed ABI exports only, and a single unshared 32-bit linear memory. Module-size, static/live memory, output-size, and timeout ceilings are host-configured runtime policies (for example, `LIMITS` on untrusted QR readers), not hardcoded protocol limits.
- The registered FHIR engine reuses a WASM instance and verified objects. Adaptive coding state resets for each card.
- The browser reader uses a Worker where available. A FHIR decode exceeding 30 seconds including queue time terminates the Worker and rejects pending requests. Direct in-process calls need their own isolation and timeout policy.
- **Mandatory SHA-256 pinning:** Registered codecs are checked against their pinned `registry.json` `sha256`; hash-addressed codecs are checked against the 32-byte digest carried in the card body; fallback verifier modules (`VERIFY-ABI v0.1`) are checked against their policy-pinned SHA-256.
- **Bounded inflation:** Any `zip: "DEF"` linked payload is stream-inflated with a hard byte ceiling (`maxInflateBytes`), and `zip: "DEF"` is rejected outright on `application/shc2`.

A reader that displays a failed card for diagnosis must clearly identify the data as untrusted. The host must also treat decoded strings as untrusted input.

## 2. Integrity check vs. cryptographic authentication

The trailing **2-byte SHA-256 check** is strictly an accidental-damage and truncation detector (catching `65,535` of `65,536` random corruptions). It provides **zero** tamper resistance against an active attacker, who can trivially recompute the 2-byte check after altering a card.

Cryptographic authenticity comes only from an **authentication wrapper** (`0x80 0x00 0x01` hash-listed card or `0x80 0x00 0x02` signed card) verified against an issuer's trusted public key (`/.well-known/jwks.json` or pinned trust store).

## 3. Check-then-show verification

Refusing to display a failed card hides useful diagnostic context (for instance, letting a clinician see that a revoked or mismatched card was presented, or inspecting a tampered demo card). Conversely, displaying a failed card with subtle or ambiguous labels risks misleading a clinician into trusting forged data.

Three rules resolve that tension cleanly:

- **Verify before decode:** Authentication and card-binding checks always complete before the codec runs, so trust state is known upfront and never retroactively downgraded after display.
- **Refuse damage and reserved framing outright:** Truncated cards, failed 2-byte checks, malformed wrappers, reserved structural tags, failed WASM audits, and exceeded host limits never reach display.
- **Show authentication failures loudly:** Revoked cards, unlisted cards, invalid signatures, and unbound linked records are shown with a non-dismissible failure banner, untrusted styling, zero positive trust wording anywhere on the page, and no automatic fetch of embedded links (requiring an explicit, repeated-warning click).

## 4. Hash-list anonymity sets (honest analysis)

Hash-listed cards (`0x80 0x00 0x01`) avoid transmitting a card's full 256-bit digest by requesting a static bucket file indexed by a hex prefix (`/.well-known/shc2-hashes/<prefix>.json`). Each card also carries a 16-byte random `salt`, preventing offline dictionary probing of published buckets or cross-card correlation of identical records.

However, **the anonymity set of a hash-bucket lookup depends directly on issuer population size and prefix length:**

- With the default **4-hex prefix** (`65,536` buckets), an issuer with `1,000,000` active cards averages ~15 cards per bucket (meaningful k-anonymity).
- An issuer with only `100` or `1,000` active cards using a 4-hex prefix will have **at most 1 card in nearly every populated bucket**. In that regime, the CDN or static host observing a request for `/a3f9.json` learns which specific card was checked, along with the verifier's IP address and timestamp.
- **Mitigation:** Issuers with small active card populations should choose a shorter prefix — such as **2 hex characters (`256` buckets)** — or pad buckets with synthetic decoy hashes, balancing bucket download size against anonymity set size. Readers query 4-hex first and fall back to 2-hex on HTTP `404`.
- **What buckets never reveal:** Because each digest is `SHA-256("shc2-hash-v1\0" || salt || card_body)` with a 128-bit random salt, published buckets reveal zero clinical content and cannot be inverted to guess patient data even by someone who knows the clinical values.

## 5. Linked-record and URL privacy

- **URI fragments (`#`) stay client-side:** In viewer-prefixed QR text (`https://lab.smarthealth.cards/#shc2:/...`) and link text (`https://lab.smarthealth.cards/#shc2:/b/...`), everything after `#` is processed in the browser and is not sent to the web server in HTTP requests.
- **Link persistence risk:** Unlike a QR shown transiently on a screen, link text (`shc2:/b/...`) pasted into email, SMS, or chat remains wherever those messages are stored and cannot be recalled.
- **Confidentiality of linked records:** Linked JWE payloads are encrypted end-to-end with a 256-bit `AES-256-GCM` key carried inside the card (`shlink.key`), so the hosting server or CDN cannot read the linked record. However, the hosting server *does* observe access timing, client IP, and the `recipient` query/POST parameter when a link is resolved.
- **Pre-fetch link authentication:** Wrapping a link-only card in a hash-listed wrapper (`0x80 0x00 0x01`) lets the reader authenticate `shlink.url` and `shlink.key` against the issuer *before* making any HTTP request to `shlink.url`.

## 6. What revocation can and cannot guarantee

- **Hash-listed cards:** Revocation is as fresh as the bucket cache. An issuer revokes a card by moving its salted digest into `payload.revoked` (or removing it from `payload.hashes`) and re-signing the bucket. Readers that cannot reach the issuer (`unreachable`) show a caution state rather than asserting validity; CDN TTLs and `payload.exp` bound staleness.
- **Signed cards (inline QR `ES384` or link-text `ML-DSA-65`):** A purely offline inline signature has no live revocation check unless paired with a short validity window or hosted behind a revocable linked-record endpoint.
- **Linked records:** An issuer or patient can revoke future fetches by deleting or expiring the hosted JWE or manifest endpoint (or enforcing `shlink.exp` and passcodes in manifest mode), though copies already fetched by a recipient remain with that recipient.

## 7. Post-quantum readiness and `ES384` transitional status

- **Post-quantum default (`ML-DSA-65`, `alg_id = 1`):** Hash-list bucket JWSs (`0x80 0x00 0x01`), link-text signed cards (`shc2:/b/`), and signed `application/shc2` linked records use FIPS 204 `ML-DSA-65`. Hash-listed buckets are always server-hosted and remain strictly `ML-DSA-65` only.
- **Classical transitional inline-QR option (`ES384`, `alg_id = 4`):** Because `ML-DSA-65` signatures (`3,309` B) exceed single-symbol QR Version 40-L capacity, `ES384` (ECDSA P-384 / SHA-384, 96-byte raw `r || s` signature, ~134 B total wrapper overhead) is provided as an explicitly labelled **classical transitional** algorithm for offline inline-QR signatures. It uses native WebCrypto on NIST P-384 (CNSA 2.0 / NIST Category 3 classical security) and exercises live `alg_id` agility today.
- **Honest trade-off:** `ES384` is **not** post-quantum. Unlike confidentiality, signature forgery requires a cryptographically relevant quantum computer (CRQC) *at or before verification time*, so short-lived offline QR verification today is practical — but long-lived credentials verified years later (or under strict post-quantum mandates) should use `ML-DSA-65` (via hash-listed QR cards, `shc2:/b/` link text, or bound `application/shc2` linked records). Readers label `ES384` distinctly from post-quantum `ML-DSA-65` (`postQuantum: false`), and strict post-quantum-only readers can set `allowedAlgs: [AUTH_ALG.ML_DSA_65]` to treat `ES384` cards as `unsupported-alg` (caution state).
- **Forward migration (`alg_id 5+`):** Once NIST finalizes compact post-quantum signature standards (such as FN-DSA-512 / FIPS 206 or Round-3 additional signature schemes under ~700 B), a new `alg_id` enables offline post-quantum signed cards inside a single QR symbol under the exact same wrapper format and reader policy model.
