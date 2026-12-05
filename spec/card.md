# Card Framing, Check, and Reserved Tags

Standing: Normative · Version 0.2

This specification defines the binary framing of a card: its card body, codec reference, 2-byte integrity check, optional outer authentication wrapper sentinel, exact parse order, and complete table of defined and reserved tags. Reference implementation: [`src/card.ts`](../src/card.ts).

## 1. Card structure

Every card is a non-empty binary payload ending with a 2-byte integrity **check**. A card is either **unsigned** or wrapped in an **authentication wrapper**:

```text
Unsigned card:
┌───────────────────────────────────────────┬─────────────┐
│ card_body = codec_ref || codec_input      │ check (2 B) │
└───────────────────────────────────────────┴─────────────┘

Wrapped card (authentication wrapper):
┌──────────────┬───────────┬─────────────┬──────────────────────────┬─────────────┐
│ 0x80 0x00    │ tag (1 B) │ auth_fields │ card_body                │ check (2 B) │
└──────────────┴───────────┴─────────────┴──────────────────────────┴─────────────┘
```

The trailing 2-byte check always covers the **entire** outer card (everything preceding the final 2 bytes). A wrapped `card_body` carries no inner duplicate check.

## 2. Canonical unsigned LEB128

Unsigned variable-length integers (`codec_id` and signed-card `sig_len`) use canonical unsigned LEB128:

1. Each byte carries 7 payload bits in bits `0..6` (little-endian base 128); bit 7 (`0x80`) is `1` on every byte except the last and `0` on the final byte.
2. **Shortest form required:** If an encoding uses more than 1 byte, its final byte MUST NOT be `0x00`. Padded forms such as `0x80 0x00` or `0x81 0x00` are non-canonical and MUST be rejected wherever a canonical ULEB128 integer is expected.
3. **Length bound:** Encodings of `codec_id` and `sig_len` MUST NOT exceed 8 bytes (representing non-negative safe integers).

## 3. Card body (`codec_ref || codec_input`)

A card body begins with a **codec reference** (`codec_ref`), followed immediately by `codec_input` (0 or more bytes passed untouched to the codec):

- **Registered codec (`id >= 1`):** Canonical unsigned LEB128 integer `id`.
  - Ids `1..127` occupy 1 byte (`0x01..0x7F`).
  - Ids `128..16,383` occupy 2 bytes.
- **Hash-addressed codec (`id == 0`):** The single byte `0x00`, followed immediately by the 32 raw bytes of `SHA-256(codec_wasm_bytes)`. If fewer than 32 bytes follow `0x00`, the card body is truncated and MUST be refused.

There is no separate version byte or length field on the card body.

## 4. Integrity check (`CHECK_BYTES = 2`)

Every card ends with `check = SHA-256(card[0 .. len - 2])[0 .. 2]`.

- Minimum valid card length is 3 bytes (`1 B` minimum body + `2 B` check).
- A reader MUST verify and strip `check` before inspecting the authentication wrapper, codec reference, or codec input.
- A card whose check fails MUST be refused outright ([`spec/reader.md`](reader.md#4-outright-refusals-d3)).

## 5. Authentication wrapper sentinel (`0x80 0x00`)

In canonical unsigned LEB128:

- `0` is encoded as the single byte `0x00`.
- Every multi-byte canonical encoding has a non-zero final byte.

Therefore, the 2-byte sequence `0x80 0x00` can never begin any valid unsigned card body. Protocol v0.2 assigns `0x80 0x00` as the outer authentication wrapper sentinel, followed immediately by a 1-byte wrapper kind tag:

- `0x80 0x00 0x01` (`ENVELOPE_HASH_LISTED`): Hash-listed card ([`spec/auth.md`](auth.md#2-hash-listed-cards-0x80-0x00-0x01)).
- `0x80 0x00 0x02` (`ENVELOPE_SIGNED`): Signed card ([`spec/auth.md`](auth.md#3-signed-cards-0x80-0x00-0x02)).
- `0x80 0x00 0x03..0xFF`: Reserved.

Note that `0x80 0x00` with no following tag byte is malformed and MUST be refused.

## 6. Issuer string encoding (`iss_utf8`)

Where an authentication wrapper encodes an issuer (`ENVELOPE_HASH_LISTED` or `ENVELOPE_SIGNED` `iss-kid`):

1. When packing, the sender strips any leading `https://` (case-insensitive) and any trailing `/` characters, and encodes the result as UTF-8.
2. `iss_len` is a 1-byte unsigned integer in `1..255`. Length `0` is invalid and MUST be refused.
3. `iss_utf8` MUST be valid UTF-8 (fatal decoding; invalid sequences MUST be refused).
4. When constructing URLs from `iss_utf8`, readers prepend `https://` unless an explicit `http://`, `https://`, or relative `/` prefix is present.

## 7. Exact parse order

`parseEnvelope(bytes)` MUST execute in the following strict order:

1. **Length & check:** Verify `bytes.length >= 3` and `bytes[len - 2 .. len] == SHA-256(bytes[0 .. len - 2])[0 .. 2]`. Strip the trailing 2 bytes to obtain `outer_body`.
2. **Sentinel dispatch:**
   - If `outer_body.length >= 2` and `outer_body[0] == 0x80` and `outer_body[1] == 0x00`:
     a. Read 1-byte `tag = outer_body[2]` (refuse if missing).
     b. If `tag == 0x01`: parse `iss_len` (`1..255`), `iss_utf8` (valid UTF-8), `salt` (16 B), and require at least 1 byte remaining for `card_body`. Parse `card_body` structurally (Step 3). Compute `digest_input = "shc2-hash-v1\0" || salt || card_body`.
     c. If `tag == 0x02`: parse `alg_id` (1 B), `key_ref`, `bind_bytes`, canonical ULEB128 `sig_len` (`>= 1`), `sig` (`sig_len` B), and require at least 1 byte remaining for `card_body`. Parse `card_body` structurally (Step 3). Compute `sig_input = "shc2-sig-v1\0" || alg_id || key_ref_bytes || bind_bytes || card_body`.
     d. For any other `tag` (`0x00`, `0x03..0xFF`): refuse outright.
   - Otherwise, treat `outer_body` directly as an unsigned `card_body` (Step 3).
3. **Inner card body parse:** Decode canonical ULEB128 `codec_id` from `card_body[0..]`.
   - If `codec_id != 0`: `codec_ref = { id: codec_id }`, `codec_input = remaining bytes`.
   - If `codec_id == 0`: require at least 32 remaining bytes; `codec_ref = { sha256: next 32 bytes }`, `codec_input = remaining bytes`.

## 8. Complete table of defined and reserved tags

### 8.1 Authentication wrapper tags (byte 2 after `0x80 0x00`)

| Tag | Constant (`src/card.ts`) | Status | Behavior on encounter |
|---|---|---|---|
| `0x00` | — | Reserved | MUST refuse outright (D3) |
| `0x01` | `ENVELOPE_HASH_LISTED` | Defined | Hash-listed card ([`spec/auth.md`](auth.md#2-hash-listed-cards-0x80-0x00-0x01)) |
| `0x02` | `ENVELOPE_SIGNED` | Defined | Signed card ([`spec/auth.md`](auth.md#3-signed-cards-0x80-0x00-0x02)) |
| `0x03..0xFF` | — | Reserved | MUST refuse outright (D3) |

### 8.2 Signed-card `key_ref` tags

| Tag | Kind | Layout | Status | Behavior on encounter |
|---|---|---|---|---|
| `0x00` | `iss-kid` | `0x00 \|\| iss_len(1 B) \|\| iss_utf8 \|\| kid_prefix(8 B)` | Defined | Match `kidPrefix8` in issuer JWKS |
| `0x01` | `key-hint` | `0x01 \|\| hint(8 B)` | Defined | Match `keyHint8(pub)` in local/supplied JWKS |
| `0x02..0xFF` | — | — | Reserved | MUST refuse outright (D3) |

### 8.3 Signed-card `bind_kind` tags

| Tag | Constant (`src/card.ts`) | Layout | Status | Behavior on encounter |
|---|---|---|---|---|
| `0x00` | `BIND_NONE` | `0x00` (1 B) | Defined | Standalone signed card |
| `0x01` | `BIND_TO_CARD` | `0x01 \|\| bound_card_sha256(32 B)` (33 B) | Defined | Bound to `SHA-256(bound_card_body)` |
| `0x02..0xFF` | — | — | Reserved | MUST refuse outright (D3) |

### 8.4 Signed-card `alg_id` values

| `alg_id` | Constant (`AUTH_ALG`) | Algorithm | Signature / public key | Status | Behavior |
|---:|---|---|---|---|---|
| `0` | — | Unassigned | — | Reserved | Parse succeeds; reader marks caution (`unsupported-alg`) |
| `1` | `ML_DSA_65` | FIPS 204 `ML-DSA-65` (`ctx = ""`) | `3,309 B` / `1,952 B` | Active default (post-quantum) | Verify via native WebCrypto or `VERIFY-ABI v0.1` |
| `2` | `ES256` | ECDSA P-256 / SHA-256 | `64 B` / `65 B` | Reserved | Unsupported by v0.2 verifier → reader caution state |
| `3` | `ED25519` | Ed25519 | `64 B` / `32 B` | Reserved | Unsupported by v0.2 verifier → reader caution state |
| `4` | `ES384` | ECDSA P-384 / SHA-384 | `96 B (raw r \|\| s)` / `97 B SEC1 (EC P-384 JWK)` | Active (classical transitional, fits inline in QR) | Verify via WebCrypto ECDSA P-384 / SHA-384 unless disallowed by reader `allowedAlgs` policy (`unsupported-alg` → caution state) |
| `5..255` | — | Unassigned (future compact PQ schemes) | variable (`sig_len`) | Reserved | Unsupported by v0.2 verifier → reader caution state |

Note the intentional distinction: an unknown structural tag (`envelope tag`, `key_ref` tag, or `bind_kind` tag) makes the framing unparseable and is refused outright (D3), whereas an unrecognized or policy-disallowed `alg_id` has a self-delimited `sig_len` so the envelope parses cleanly and the reader reports `"Signed, but the signature could not be checked."` (D2).

## 9. Test vectors

Executable test vectors covering unsigned registered cards, unsigned hash-addressed cards, bad checks, non-canonical LEB128, and reserved tag refusals live in [`spec/vectors/card.json`](vectors/card.json).
