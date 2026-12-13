# Reader Behavior, Trust States, and Refusals

Standing: Normative

This specification defines what a conformant reader MUST check, in what order, how it resolves unified `fhir` (`id: 2`) packs and legacy cards, what it MUST refuse outright, and how it MUST label and present decoded records and derived clinical data. Reference implementation: [`web/core/viewer/load.ts`](../web/core/viewer/load.ts), [`src/merkle-worker.ts`](../src/merkle-worker.ts), [`src/merkle-store.ts`](../src/merkle-store.ts), and [`web/components/viewer/ViewerApp.tsx`](../web/components/viewer/ViewerApp.tsx).

## 1. Fixed check order

**Principle:** Check everything that operates on bytes *before* running any decoder, never hide the result of an authentication check, verify every `MKV1` data object by SHA-256 before loading it into the fixed engine, and refuse outright only what is structurally damaged, reserved, or unsafe to run.

For every card (scanned QR text, pasted link text, or decrypted `application/shc2` linked record), a reader MUST execute steps in this exact order:

1. **Transport decode** (for QR text or link text): convert digits or `shc2:/b/` base64url to raw bytes ([`spec/transport.md`](transport.md)).
2. **Integrity check & wrapper framing:** verify and strip the trailing 2-byte SHA-256 check, dispatch the optional `0x80 0x00` authentication wrapper, and structurally parse the inner `card_body` ([`spec/card.md`](card.md#7-exact-parse-order)).
3. **Authentication evidence.** Before any issuer contact apply local policy to the destination and information disclosed. Check installed evidence first. Declining a verification request leaves the check unresolved. Apply the same policy independently to a linked card. Verification of an embedded link does not authorize fetching it.
   - **Unsigned card:** record neutral unsigned state.
   - **Hash-listed card (`0x80 0x00 0x01`):** compute salted digest, check [installed binary evidence](evidence.md) first when provisioned for that stream. For the JSON stream check local evidence first, apply reader disclosure policy before any issuer contact, enforce `allowedBucketAlgs` (yielding caution state `unsupported-alg` if unsupported or disallowed), and verify the post-quantum bucket signature, required claims, expiry, revocation, and membership ([`spec/auth.md`](auth.md#25-verification--revocation-rules)).
   - **Signed card (`0x80 0x00 0x02`):** enforce `allowedAlgs` / `allowedLinkedAlgs`, resolve issuer key by strict `key_ref` kind, verify inline signature over `sig_input`, and — for linked records — verify `bind_kind === 0x01` and `binds_sha256 === SHA-256(scanned_card_body)` ([`spec/auth.md`](auth.md#3-signed-cards-0x80-0x00-0x02), [`spec/linked-records.md`](linked-records.md#4-card-binding-binds_sha256)).
4. **Decoder resolution & `MKV1` pure-Pack hydration:**
   - **Built-in `raw` (`id: 1`):** decode directly in host code with zero WASM.
   - **Unified `fhir` (`id: 2`, primary architecture):**
     1. Verify the pinned decoder and Base for the selected catalog release. A reader may install multiple releases in isolation.
     2. Inspect the header before decoding. Use the pinned Base for an implicit reference, or the full 32-byte manifest digest carried on the card.
     3. An offline reader MUST restrict resolution to installed manifests and their verified children. If a Pack is unavailable, report that fact. Never substitute another Pack or automatically contact a server. A separately configured online resolver MAY use trusted mirrors subject to host policy.
     4. Verify the SHA-256 of the manifest and every referenced object before loading it. Refuse any mismatch or malformed envelope. Use [the engine ABI](codec-abi.md) for the reference implementation.
   - **Other codecs:** Reject unsupported references. A deployment enabling custom hash-addressed modules MUST verify the module digest, audit the binary and isolate execution under host limits.
5. **Decode under local limits.** For `fhir`, decode the SH2 payload with the selected objects and validate the clinical contents under [the contents contract](codec-abi.md#4-card-contents-contract). A browser using the WASM engine runs `shc2_decode` inside a worker. For `raw`, return the exact bytes, including an empty payload. Interpret clinical JSON only under the [raw clinical convention](../codecs/raw/FORMAT.md#3-clinical-fhir-convention). A reader unable to present an opaque payload should report its unsupported content type.
6. **Present the result.** Apply the trust treatment for Step 3. A signature check never replaces isolation, decoder limits or validation of the decoded content. Authentication can fail while decoding succeeds. The presentation rules below keep failures visible for inspection. A deployment may independently refuse to rely on that content.

### 1.1 Recognition and clinical checks

Apply [clinical requirements](overview.md#2-choose-the-contents) to the selected Bundle. Keep the result separate from signature status and choice of display. A reader reporting a local match MUST evaluate the corresponding rules against that Bundle. When presenting a declaration, distinguish an unsupported or unavailable check from a completed check whose requirements failed. A bare Health Link has no inline clinical result. On opening a linked Bundle, evaluate its contents independently of any preview.

The [reference viewer](../docs/recognition.md) uses local content signals to identify candidate definitions. A worker checks those candidates, exact known declarations and installed definitions without signals. A reader can inspect source entries when a clinical view is partial or unavailable. The viewer also offers an exhaustive comparison with installed definitions. These selection and interface choices are local to the lab.

## 2. Trust states and label wording

A reader MUST classify every displayed card or linked record into the exact trust state matching the outcome of Step 3 and present the corresponding treatment. Suggested labels below illustrate meaning. Readers may adapt wording for language and context. Distinguish a valid signature from independent trust in an issuer. A reader MUST NOT imply verification if a user declined a required lookup.

| # | Situation | Shown? | Treatment | Example label |
|---:|---|---|---|---|
| 1 | Unsigned card | Yes | Neutral | `Unsigned. No issuer has vouched for this card.` |
| 2 | Hash list: card is on the issuer's list | Yes | Positive | `Hash-listed by <iss>` |
| 3 | Hash list: list unavailable (offline, declined or network error) | Yes | Caution | `Could not check this card with <iss>.` |
| 4 | Hash list: bucket JWS `alg` unsupported or disallowed by `allowedBucketAlgs` (`unsupported-alg`) | Yes | Caution | `Cannot check the list for <iss>. This signature algorithm is unsupported.` |
| 5 | Hash list: card not on the list, or the list's signature is invalid / expired / missing required claims | Yes | **Loud** | `List verification failed for <iss>.` |
| 6 | Hash list: card revoked | Yes | **Loud** | `Revoked by issuer <iss>` |
| 7 | Signed card: signature invalid | Yes | **Loud** | `Signature does not match. This card may have been altered or forged.` |
| 8 | Signed card: key not found, algorithm unsupported or disallowed by reader policy (`unsupported-alg`), or verifier/JWKS unreachable | Yes | Caution | `Signed, but the signature could not be checked.` |
| 9 | Linked record: signed and bound to this card | Yes | Positive | `Signed by <iss> and bound to this card` |
| 10 | Linked record: signed, but bound to a different card or not bound (`bind_kind = 0x00`) | Yes | **Loud** | `Signed by <iss>, but not issued for this card` |
| 11 | Linked record: signature invalid | Yes | **Loud** | `Signature does not match. This card may have been altered or forged.` |
| 12 | Linked record: unsigned (plain `application/fhir+json` or unsigned `application/shc2`) | Yes | Neutral or caution | `Unsigned linked record` |

Additional states governed by the same table:

- **Signed card (standalone): signature valid:** Show the successful check and identify the key source where known. Use `Signed by <iss>` only if issuer trust policy also succeeds. For a key hint without issuer attribution use `Signed card`. Readers MUST distinguish post-quantum `ML-DSA-65` (`postQuantum: true`) from classical transitional `ES384` (`postQuantum: false`, e.g. labelling the algorithm indicator as classical / transitional rather than post-quantum) so users and verifiers never mistake a classical signature for post-quantum protection.
- **Reader algorithm policy (`unsupported-alg`):** Caution state `unsupported-alg` applies both to hash-list buckets whose JWS `alg` is unknown or excluded by `allowedBucketAlgs` (row 4, never loud forgery) and to signed cards whose `alg_id` is unknown or excluded by `allowedAlgs` / `allowedLinkedAlgs` (row 8, e.g., a strict post-quantum-only reader configured with `allowedAlgs: [1]` rejecting an `ES384` card).
- **Hash-listed linked record (`application/shc2` with `0x80 0x00 0x01`):** Checked with the exact same hash-list verification as a scanned card and labelled using rows 2–6.
- **Formatting `<iss>`:** Readers display `<iss>` cleanly without a redundant `https://` scheme or trailing `/` (e.g., `lab.smarthealth.cards`).

### 2.1 Strict rule on the word "verified"

A reader MUST claim successful verification only for the evidence actually checked. Every applicable signature, list and binding check must pass. An offline reader with a trusted key can verify an inline signature. With a signed list, state the snapshot time. Readers MUST NOT imply a live status check from a cached list. Unsigned, unchecked and failed records cannot receive positive verification labels. A negative label such as “Not verified” is appropriate when a check could not be completed.

## 3. Loud treatment and explicit warned clicks

Whenever a card or linked record is in a **loud** state (rows 5, 6, 7, 10, or 11), the reader MUST enforce **all four** of the following requirements:

1. **Non-dismissible failure banner:** Display a prominent failure alert banner (`role="alert"`) directly above the record that cannot be dismissed by the user.
2. **Untrusted record styling:** Visually style the decoded record container as untrusted for inspection only.
3. **Zero positive trust wording:** Display NO positive trust badges, green checkmarks, or positive trust wording anywhere on the page. If the scanned card itself failed loudly (for example, it was revoked) and the user explicitly clicks through to a linked record, the page MUST remain in loud untrusted treatment even if the linked file's own signature is valid.
4. **No automatic link fetch:** The reader MUST NOT automatically fetch any embedded SMART Health Link carried by a card in a loud failure state.

### 3.1 Explicit warned click on failed cards

When a card in a loud failure state carries an embedded link, the reader MAY allow the user to inspect the linked record through an explicit user action. That action MUST clearly warn the user (repeating the card's failure state — e.g., that the card was revoked, not listed, or failed signature verification) before issuing any network request to `shlink.url`.

## 4. Outright refusals

A reader MUST refuse the affected input and display no contents from it in the cases below. Report errors separately. A failed linked request does not invalidate previously decoded inline data.

1. **Invalid transport text:** Non-digit characters, impossible digit length, out-of-range digit block, or invalid / non-canonical base64url after `shc2:/b/`.
2. **Failed 2-byte check:** Card shorter than 3 bytes or trailing 2 bytes do not match `SHA-256(preceding_bytes)[0..2]` (damaged or truncated).
3. **Malformed wrapper or card body:** Truncated wrapper fields, invalid UTF-8 issuer, `iss_len == 0`, invalid `iss_utf8` syntax (schemes, whitespace/controls, dot-segments, userinfo, query/fragment, or leading/trailing `/` per [`spec/card.md`](card.md#6-issuer-string-encoding-iss_utf8)), non-canonical or out-of-bounds ULEB128 (`codec_id` or `sig_len` exceeding 8 bytes or `2^53 - 1`), `sig_len == 0`, or truncated 32-byte codec hash.
4. **Reserved structural tag or codepoint:** Any reserved authentication wrapper tag (`0x00`, `0x03..0xFF`), reserved `key_ref` tag (`0x02..0xFF`), reserved `bind_kind` tag (`0x02..0xFF`), or reserved hash-addressed `codec_id` (`120..127`).
5. **Decoder, pack integrity, or sandbox failure:** Invalid SH2 stream or contents, unknown registered codec id, failed `sha256` pin check on `shc2-merkle-decode.wasm`, failed `SHA-256` integrity check on any fetched `MKV1` manifest or child pack object, unreachable required `MKV1` pack object, failed static WASM protocol audit (imports, start section, exception tags, SIMD/threads/table/reference-type opcodes, shared/memory64 memory), or exceeded host-configured policy limits (module size, input size, static or live memory ceiling, output size, or Worker timeout).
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

Any clinical guidance, risk score, phenotype classification, dosing recommendation, or computed summary derived from source observations — whether tagged in `meta.tag` with `https://lab.smarthealth.cards/CodeSystem/codec-provenance` / code `codec-derived` (such as glucose statistics) or computed by a viewer — is a **derived artifact**, never a primary clinical record.

A reader MUST:

1. Explicitly label derived outputs (including every resource carrying `https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived`) as **derived** (or computed), visually distinct from recorded source facts.
2. Surface provenance: the pack/profile or viewer calculation name and version, the rule or guideline knowledge-base version when applicable, and the source inputs on which it depends.
3. Never present derived clinical decision support as an issuer-attested clinical assertion (an issuer's authentication covers the compact source facts on the card; derived outputs remain traceable to the deterministic calculation that produced them).
