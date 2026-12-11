# Reader Behavior, Trust States, and Refusals

Standing: Normative

This specification defines what a conformant reader MUST check, in what order, how it resolves unified `shc2-merkle` (`id: 2`) packs and legacy cards, what it MUST refuse outright, and how it MUST label and present decoded records and derived clinical data. Reference implementation: [`web/core/viewer/load.ts`](../web/core/viewer/load.ts), [`src/merkle-worker.ts`](../src/merkle-worker.ts), [`src/merkle-store.ts`](../src/merkle-store.ts), and [`web/components/viewer/ViewerApp.tsx`](../web/components/viewer/ViewerApp.tsx).

## 1. Fixed check order

**Principle:** Check everything that operates on bytes *before* running any decoder, never hide the result of an authentication check, verify every `MKV1` data object by SHA-256 before loading it into the fixed engine, and refuse outright only what is structurally damaged, reserved, or unsafe to run.

For every card (scanned QR text, pasted link text, or decrypted `application/shc2` linked record), a reader MUST execute steps in this exact order:

1. **Transport decode** (for QR text or link text): convert digits or `shc2:/b/` base64url to raw bytes ([`spec/transport.md`](transport.md)).
2. **Integrity check & wrapper framing:** verify and strip the trailing 2-byte SHA-256 check, dispatch the optional `0x80 0x00` authentication wrapper, and structurally parse the inner `card_body` ([`spec/card.md`](card.md#7-exact-parse-order)).
3. **Cryptographic & online authentication checks (BEFORE decode):**
   - **Unsigned card:** record neutral unsigned state.
   - **Hash-listed card (`0x80 0x00 0x01`):** compute salted digest, fetch issuer bucket and JWKS, enforce `allowedBucketAlgs` (yielding caution state `unsupported-alg` if unsupported or disallowed), and verify the post-quantum bucket signature, required claims, expiry, revocation, and membership ([`spec/auth.md`](auth.md#25-verification--revocation-rules)).
   - **Signed card (`0x80 0x00 0x02`):** resolve issuer key by strict `key_ref` kind, enforce `allowedAlgs` / `allowedLinkedAlgs`, verify inline signature over `sig_input`, and — for linked records — verify `bind_kind === 0x01` and `binds_sha256 === SHA-256(scanned_card_body)` ([`spec/auth.md`](auth.md#3-signed-cards-0x80-0x00-0x02), [`spec/linked-records.md`](linked-records.md#4-card-binding-binds_sha256)).
4. **Decoder resolution & `MKV1` pure-data pack hydration:**
   - **Built-in `raw` (`id: 1`):** decode directly in host code with zero WASM.
   - **Unified `shc2-merkle` (`id: 2`, primary architecture):**
     1. Preload/reuse the single fixed, SHA-256-pinned, statically audited `shc2-merkle-decode.wasm` (`~226 KiB` Brotli) inside a persistent isolated Web Worker ([`src/merkle-worker.ts`](../src/merkle-worker.ts), [`spec/codec-abi.md`](codec-abi.md)).
     2. Parse the `SH2` card header (`parseMerkleCardHeader`) to determine the manifest SHA-256 (32-byte full hash, 16-byte prefix, 1-byte registered alias, or A0 baseline).
     3. Resolve the flat `ManifestObj` and fetch only missing child `MKV1` objects in parallel via `MerkleObjectFetcher` ([`src/merkle-store.ts`](../src/merkle-store.ts)), querying `<iss>/.well-known/shc2-packs/<sha256>.bin` first (when the card carries an issuer) and falling back to configured mirrors (`/packs/<sha256>.bin`), streaming download/hydration progress to the UI.
     4. Verify `SHA-256(fetched_bytes) === expected_hash` in WebCrypto before loading each object into the Worker via `shc2_put_object` (which re-verifies SHA-256 inside WASM). Reject immediately on any digest mismatch or invalid `MKV1` header.
   - **Retired legacy v0 demo QRs (`0x00 || sha256` or retired `id: 2`):** The reference reader recognizes retired printed/archived legacy v0 demo QRs strictly via an exact `SHA-256(card_bytes)` lookup shim ([`web/core/viewer/aliases.ts`](../web/core/viewer/aliases.ts)) without downloading or executing arbitrary per-card legacy WASM. If a deployment explicitly enables custom hash-addressed `CODEC-ABI v0.2` modules, it MUST verify the 32-byte digest and run full static audit + isolated Worker execution ([`spec/registry.md`](registry.md), [`spec/codec-abi.md`](codec-abi.md#8-sandbox-execution--static-audit)).
5. **Sandboxed decode execution:** execute `shc2_decode` inside the persistent Web Worker under host-configured memory, output, and timeout policies to obtain lossless card contents (`{ bundle?, shlink? }`).
6. **Display with exact trust treatment:** present the decoded record labelled strictly with the outcome of Step 3 (Section 2).

The security boundary against hostile bytes is the zero-import, statically audited `shc2-merkle-decode.wasm` WebAssembly sandbox combined with pure-data-only SHA-256-verified `MKV1` objects (no executable code per card or domain) — **not** the signature. Therefore, a failed signature, revocation, missing hash-list entry, or unbound linked record does NOT hide the decoded content; instead, it triggers **loud** untrusted treatment (Section 3).

## 2. Trust states and label wording

A reader MUST classify every displayed card or linked record into the exact trust state matching the outcome of Step 3 and present the corresponding treatment and label wording:

| # | Situation | Shown? | Treatment | Required label wording |
|---:|---|---|---|---|
| 1 | Unsigned card | Yes | Neutral | `Unsigned. No issuer has vouched for this card.` |
| 2 | Hash list: card is on the issuer's list | Yes | Positive | `Hash-listed by <iss>` |
| 3 | Hash list: list unreachable (offline / network error) | Yes | Caution | `Could not reach issuer <iss> to check this card.` |
| 4 | Hash list: bucket JWS `alg` unsupported or disallowed by `allowedBucketAlgs` (`unsupported-alg`) | Yes | Caution | `Hash-listed by <iss>, but the bucket signature algorithm is not supported by this reader.` |
| 5 | Hash list: card not on the list, or the list's signature is invalid / expired / missing required claims | Yes | **Loud** | `Issuer <iss> does not list this card` |
| 6 | Hash list: card revoked | Yes | **Loud** | `Revoked by issuer <iss>` |
| 7 | Signed card: signature invalid | Yes | **Loud** | `Signature does not match. This card may have been altered or forged.` |
| 8 | Signed card: key not found, algorithm unsupported or disallowed by reader policy (`unsupported-alg`), or verifier/JWKS unreachable | Yes | Caution | `Signed, but the signature could not be checked.` |
| 9 | Linked record: signed and bound to this card | Yes | Positive | `Signed by <iss> and bound to this card` |
| 10 | Linked record: signed, but bound to a different card or not bound (`bind_kind = 0x00`) | Yes | **Loud** | `Signed by <iss>, but not issued for this card` |
| 11 | Linked record: signature invalid | Yes | **Loud** | `Signature does not match. This card may have been altered or forged.` |
| 12 | Linked record: unsigned (plain `application/fhir+json` or unsigned `application/shc2`) | Yes | Neutral or caution | `Unsigned linked record` |

Additional states governed by the same table:

- **Signed card (standalone): signature valid:** Shown with positive treatment naming the issuer (`Signed by <iss>` for `iss-kid`, or `Signed card` for `key-hint`). Readers MUST distinguish post-quantum `ML-DSA-65` (`postQuantum: true`) from classical transitional `ES384` (`postQuantum: false`, e.g. labelling the algorithm indicator as classical / transitional rather than post-quantum) so users and verifiers never mistake a classical signature for post-quantum protection.
- **Reader algorithm policy (`unsupported-alg`):** Caution state `unsupported-alg` applies both to hash-list buckets whose JWS `alg` is unknown or excluded by `allowedBucketAlgs` (row 4, never loud forgery) and to signed cards whose `alg_id` is unknown or excluded by `allowedAlgs` / `allowedLinkedAlgs` (row 8, e.g., a strict post-quantum-only reader configured with `allowedAlgs: [1]` rejecting an `ES384` card).
- **Hash-listed linked record (`application/shc2` with `0x80 0x00 0x01`):** Checked with the exact same hash-list verification as a scanned card and labelled using rows 2–6.
- **Formatting `<iss>`:** Readers display `<iss>` cleanly without a redundant `https://` scheme or trailing `/` (e.g., `lab.smarthealth.cards`).

### 2.1 Strict rule on the word "verified"

The word **"verified"** MUST appear in the user interface **only** when every applicable cryptographic and binding check passed (positive states: row 2, valid signed card, or row 9). Plain `application/fhir+json` files, unsigned `application/shc2` files, offline/unchecked cards, and failed cards MUST NEVER be described as "verified".

## 3. Loud treatment and explicit warned clicks

Whenever a card or linked record is in a **loud** state (rows 5, 6, 7, 10, or 11), the reader MUST enforce **all four** of the following requirements:

1. **Non-dismissible failure banner:** Display a prominent failure alert banner (`role="alert"`) directly above the record that cannot be dismissed by the user.
2. **Untrusted record styling:** Visually style the decoded record container as untrusted for inspection only.
3. **Zero positive trust wording:** Display NO positive trust badges, green checkmarks, or positive trust wording anywhere on the page. If the scanned card itself failed loudly (for example, it was revoked) and the user explicitly clicks through to a linked record, the page MUST remain in loud untrusted treatment even if the linked file's own signature is valid.
4. **No automatic link fetch:** The reader MUST NOT automatically fetch any embedded SMART Health Link carried by a card in a loud failure state.

### 3.1 Explicit warned click on failed cards

When a card in a loud failure state carries an embedded link, the reader MAY allow the user to inspect the linked record through an explicit user action. That action MUST clearly warn the user (repeating the card's failure state — e.g., that the card was revoked, not listed, or failed signature verification) before issuing any network request to `shlink.url`.

## 4. Outright refusals

A reader MUST refuse the card outright — decoding and displaying **nothing** — in all of the following cases:

1. **Invalid transport text:** Non-digit characters, impossible digit length, out-of-range digit block, or invalid / non-canonical base64url after `shc2:/b/`.
2. **Failed 2-byte check:** Card shorter than 3 bytes or trailing 2 bytes do not match `SHA-256(preceding_bytes)[0..2]` (damaged or truncated).
3. **Malformed wrapper or card body:** Truncated wrapper fields, invalid UTF-8 issuer, `iss_len == 0`, invalid `iss_utf8` syntax (schemes, whitespace/controls, dot-segments, userinfo, query/fragment, or leading/trailing `/` per [`spec/card.md`](card.md#6-issuer-string-encoding-iss_utf8)), non-canonical or out-of-bounds ULEB128 (`codec_id` or `sig_len` exceeding 8 bytes or `2^53 - 1`), `sig_len == 0`, or truncated 32-byte codec hash.
4. **Reserved structural tag or codepoint:** Any reserved authentication wrapper tag (`0x00`, `0x03..0xFF`), reserved `key_ref` tag (`0x02..0xFF`), reserved `bind_kind` tag (`0x02..0xFF`), or reserved hash-addressed `codec_id` (`120..127`).
5. **Decoder, pack integrity, or sandbox failure:** Unknown registered codec id, failed `sha256` pin check on `shc2-merkle-decode.wasm`, failed `SHA-256` integrity check on any fetched `MKV1` manifest or child pack object, unreachable required `MKV1` pack object, failed static WASM protocol audit (imports, start section, exception tags, SIMD/threads/table/reference-type opcodes, shared/memory64 memory), or exceeded host-configured policy limits (module size, input size, static or live memory ceiling, output size, or Worker timeout).
6. **Linked-record transport/decryption failure:** Expired `shlink.exp`, invalid AES-256-GCM key or authentication tag, `zip: "DEF"` on `application/shc2`, or inflated payload exceeding host `maxInflateBytes`.

*(Exception on already-loud forged cards: if a linked `application/shc2` card fails its signature check loudly and its tampered inner bytes then return a format error from the decoder, a reader SHOULD preserve and display the loud authentication failure banner alongside the decode error rather than hiding the forgery behind a generic parse error. Static-audit, pack-integrity, and host-limit refusals remain outright refusals.)*

## 5. Clinical fidelity and derived data

### 5.1 Reduced cards (`SUBSETTED`)

If a decoded FHIR Bundle carries the `SUBSETTED` tag in `Bundle.meta.tag` (indicating the sender applied `prepare()` / `budget.ts` thinning to omit or coarsen data to fit a size budget), the reader MUST display a clear notice that the card was reduced and that absent items may mean "not carried" rather than "not recorded".

### 5.2 Absence, negation, and status fidelity

A reader MUST NOT say more than the card does:

- Keep **"explicitly none"** distinct from **"not recorded"**.
- Display retracted, entered-in-error, provisional, or negated clinical facts as such — or omit them; never present them as confirmed positive findings.

### 5.3 Labelling derived clinical data

Any clinical guidance, risk score, phenotype classification, dosing recommendation, or computed summary derived from source observations or genotypes — whether tagged in `meta.tag` with `https://lab.smarthealth.cards/CodeSystem/codec-provenance` / code `codec-derived` (such as pharmacogenomic guidance or glucose statistics) or computed by a viewer — is a **derived artifact**, never a primary clinical record.

A reader MUST:

1. Explicitly label derived outputs (including every resource carrying `https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived`) as **derived** (or computed), visually distinct from recorded source facts.
2. Surface provenance: the pack/profile or viewer calculation name and version, the rule or guideline knowledge-base version when applicable, and the source inputs on which it depends.
3. Never present derived clinical decision support as an issuer-attested clinical assertion (an issuer's authentication covers the compact source facts on the card; derived outputs remain traceable to the deterministic calculation that produced them).
