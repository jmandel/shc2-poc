# Security and Privacy Model

Standing: Explanation

Threat model, sandbox boundaries, cryptographic trade-offs, and privacy properties of this architecture. Normative rules live in [`spec/codec-abi.md`](../spec/codec-abi.md), [`spec/auth.md`](../spec/auth.md), [`spec/linked-records.md`](../spec/linked-records.md), and [`spec/reader.md`](../spec/reader.md).

## 1. The sandbox is the safety boundary — not the signature

A common mistake in credential systems is treating a cryptographic signature as a firewall against malformed or malicious parser inputs. Here, unsigned cards are a first-class use case (patient-reported sharing without issuer infrastructure), and even signed cards may fail verification when tampered with, expired, or offline.

Therefore, **the defense against hostile bytes is the codec sandbox**, not the signature:

- **Static WASM audit before compilation:** Every codec module is verified for protocol sandbox invariants — zero imports, no start section, no exception tags, WebAssembly 1.0 numeric value types and opcodes only (plus sign-extension, saturating float-to-int truncations, and memory-only bulk ops; no SIMD, no threads, no reference types or table bulk-memory ops), allowed ABI exports only, and a single unshared 32-bit linear memory. Module-size, static/live memory, output-size, and timeout ceilings are host-configured runtime policies (for example, `LIMITS` on untrusted QR readers), not hardcoded protocol limits.
- The registered FHIR engine reuses a WASM instance and verified objects. Adaptive coding state resets for each card.
- The browser reader uses a Worker where available. A FHIR decode exceeding 30 seconds including queue time terminates the Worker and rejects pending requests. Direct in-process calls need their own isolation and timeout policy. The current FHIR module has no enforced 64 MiB ceiling. Measured memory can exceed 150 MB. A deployment needs a tested memory budget and recovery behavior on its target devices.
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

## 4. What a list lookup reveals

The issuer signs a snapshot of salted card hashes. A reader can compare a card against that snapshot locally. Anyone who has the card can do the same. Fresh random 16-byte salts make guessing from the clinical facts alone impractical. Protect the card, including its salt.

A download can disclose the reader’s IP, time, issuer and the requested digest prefix to the server or CDN. The issuer may already know which person got each card. Even a key request can be revealing, especially if the issuer URL contains a unique path. Only use issuer endpoints allowed by reader policy. Check local evidence first. Avoid cookies, redirects and referrers. Refresh shared lists on a schedule independent of scans where feasible.

For `N` real cards uniformly distributed over `B` lists, a particular card is alone with probability `(1 − 1/B)^(N − 1)`. Count the card itself when estimating download size. These estimates assume 10,000 active cards and no revoked entries.

| Digest digits disclosed | Lists | Mean entries in the card’s list | Chance it is alone | Approximate signed download |
| --- | ---: | ---: | ---: | ---: |
| None | 1 | 10,000 | 0 | 898 kB |
| 2 | 256 | 40.06 | under 0.001% | 8.3 kB |
| 4 | 65,536 | 1.15 | 85.85% | 4.8 kB |

Each quoted hex digest with separator costs about 67 JSON bytes before base64url expansion. The signature alone adds 4,412 base64url characters. These are uncompressed decimal estimates. Padding with fake entries cannot hide a known assignment from the issuer. A large list cannot prevent correlation with other logs. Removing the prefix from a second request cannot undo an earlier disclosure.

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
- **Transitional ES384** adds a 96-byte signature and wrapper fields. [NIST IR 8547, Table 2](https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf#page=22) schedules ECDSA for deprecation after 2030 and disallowance after 2035. Migrate before 2031 where this guidance applies. Set a shorter deadline if cards will circulate for years. [FIPS 204, Table 2](https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.204.pdf#page=26) specifies 3,309 bytes for an ML-DSA-65 signature alone.
- **Policy** can require post-quantum signatures with `allowedAlgs: [AUTH_ALG.ML_DSA_65]` for inline verification. Enforce the requirement for a successful check separately before using any content. A party can always repackage public data as unsigned. A verified signature establishes control of a key. An independent trust decision connects that key to a qualified issuer. The demo key is public test material.
