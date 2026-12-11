# Card Framing, Check, and Reserved Tags

Standing: Normative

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
3. **Length and range bound:** Encodings of `codec_id` and `sig_len` MUST NOT exceed 8 bytes and MUST NOT decode to values exceeding the 53-bit safe integer range (`2^53 - 1`); any 8-byte overflow, out-of-range value, or non-canonical encoding MUST be refused outright.

## 3. Card body (`codec_ref || codec_input`)

A card body begins with a **codec reference** (`codec_ref`), followed immediately by `codec_input` (0 or more bytes passed untouched to the codec):

- **Hash-addressed codec (`codec_id == 0`, byte `0x00`):** The single byte `0x00`, followed immediately by the 32 raw bytes of `SHA-256(codec_wasm_bytes)` (0 extra tag bytes). If fewer than 32 bytes follow `0x00`, the card body is truncated and MUST be refused.
- **1-byte registered codec (`codec_id` in `1..119`, bytes `0x01..0x77`):** Canonical 1-byte ULEB128 registered codec IDs assigned in `registry.json`:
  - `1` (`0x01`): built-in `raw` bytes identity (zero framing, zero WASM).
  - `2` (`0x02`): historical `fhir-generic` baseline (retired in favor of `3`).
  - `3` (`0x03`): unified **`shc2-merkle`** lossless Merkle v1 engine (`SH2` payload referencing content-addressed `MKV1` pure-data packs; [`spec/merkle-v1/SPEC.md`](merkle-v1/SPEC.md)).
- **Reserved hash-addressing codepoints (`codec_id` in `120..127`, bytes `0x78..0x7F`):** Reserved **exclusively** for future cryptographic hash-addressing algorithms and MUST NOT be assigned as registered codec IDs in `registry.json`:
  - `120..126` (`0x78..0x7E`): Reserved for 7 future dedicated 1-byte hash-addressed codec references (`<codepoint> || <fixed_len_digest>`, 0 extra tag bytes on migration; e.g., `SHA-384`, `SHA3-256`, `SHA3-384`, `BLAKE3-256`).
  - `127` (`0x7F`): Reserved as an extensible hash-addressed escape (`0x7F || hash_alg_id(1 B) || <fixed_len_digest>`), where `hash_alg_id` MUST NOT duplicate any algorithm assigned a dedicated 1-byte codepoint in `{0, 120..126}`.
  - Encountering any `codec_id` in `120..127` MUST be refused outright.
- **Multi-byte registered codec (`codec_id >= 128`):** Multi-byte canonical ULEB128 registered codec IDs (`128..16,383` occupy 2 bytes; values exceeding 53-bit safe integers or 8 bytes MUST be refused).

There is no separate version byte or length field on the card body.

## 4. Integrity check (`CHECK_BYTES = 2`)

Every card ends with `check = SHA-256(card[0 .. len - 2])[0 .. 2]`.

- Minimum valid card length is 3 bytes (`1 B` minimum body + `2 B` check).
- A reader MUST verify and strip `check` before inspecting the authentication wrapper, codec reference, or codec input.
- A card whose check fails MUST be refused outright ([`spec/reader.md`](reader.md#4-outright-refusals)).

## 5. Authentication wrapper sentinel (`0x80 0x00`)

In canonical unsigned LEB128:

- `0` is encoded as the single byte `0x00`.
- Every multi-byte canonical encoding has a non-zero final byte.

Therefore, the 2-byte sequence `0x80 0x00` can never begin any valid unsigned card body. The protocol assigns `0x80 0x00` as the outer authentication wrapper sentinel, followed immediately by a 1-byte wrapper kind tag:

- `0x80 0x00 0x01` (`ENVELOPE_HASH_LISTED`): Hash-listed card ([`spec/auth.md`](auth.md#2-hash-listed-cards-0x80-0x00-0x01)).
- `0x80 0x00 0x02` (`ENVELOPE_SIGNED`): Signed card ([`spec/auth.md`](auth.md#3-signed-cards-0x80-0x00-0x02)).
- `0x80 0x00 0x03..0xFF`: Reserved.

Note that `0x80 0x00` with no following tag byte is malformed and MUST be refused.

## 6. Issuer string encoding (`iss_utf8`)

Where an authentication wrapper encodes an issuer (`0x80 0x00 0x01` `ENVELOPE_HASH_LISTED` or `0x80 0x00 0x02` `ENVELOPE_SIGNED` with `key_ref = 0x00`):

1. `iss_utf8` MUST be a canonical bare HTTPS issuer identifier of the form `<host>[:<port>][/<clean-path>]` with implicit `https://` and no trailing `/`.
2. When packing, the sender normalizes an `https://` issuer URL by stripping the leading `https://` (case-insensitive) and any trailing `/` characters, validates the canonical syntax below, and encodes the result as UTF-8.
3. `iss_len` is a 1-byte unsigned integer in `1..255`. Length `0` is invalid and MUST be refused.
4. `iss_utf8` MUST be valid UTF-8 (fatal decoding; invalid sequences MUST be refused).
5. `iss_utf8` MUST NOT contain any URI scheme (`http://`, `https://`, or any `://`), leading `/`, trailing `/`, userinfo (`@`), query (`?`), fragment (`#`), backslash (`\`), dot-segments (`.` or `..`), ASCII whitespace, or ASCII control characters (`0x00..0x1F`, `0x7F`).
6. Readers MUST construct issuer URLs strictly as `https://<iss_utf8>` and MUST NEVER fetch plaintext `http://` from untrusted card bytes (local/development overrides require explicit out-of-band host configuration, never wire-encoded schemes). Encountering an invalid `iss_utf8` on the wire MUST be refused outright.

## 7. Exact parse order

`parseEnvelope(bytes)` MUST execute in the following strict order:

1. **Length & check:** Verify `bytes.length >= 3` and `bytes[len - 2 .. len] == SHA-256(bytes[0 .. len - 2])[0 .. 2]`. Strip the trailing 2 bytes to obtain `outer_body`.
2. **Sentinel dispatch:**
   - If `outer_body.length >= 2` and `outer_body[0] == 0x80` and `outer_body[1] == 0x00`:
     a. Read 1-byte `tag = outer_body[2]` (refuse if missing).
     b. If `tag == 0x01`: parse `iss_len` (`1..255`), `iss_utf8` (valid UTF-8 and valid canonical bare HTTPS issuer syntax per Section 6), `salt` (16 B), and require at least 1 byte remaining for `card_body`. Parse `card_body` structurally (Step 3). Compute `digest_input = "shc2-hash-v1\0" || salt || card_body`.
     c. If `tag == 0x02`: parse `alg_id` (1 B), `key_ref` (validating canonical `iss_utf8` syntax per Section 6 when `key_ref = 0x00`), `bind_bytes`, canonical ULEB128 `sig_len` (`>= 1`), `sig` (`sig_len` B), and require at least 1 byte remaining for `card_body`. Parse `card_body` structurally (Step 3). Compute `sig_input = "shc2-sig-v1\0" || alg_id || key_ref_bytes || bind_bytes || card_body`.
     d. For any other `tag` (`0x00`, `0x03..0xFF`): refuse outright.
   - Otherwise, treat `outer_body` directly as an unsigned `card_body` (Step 3).
3. **Inner card body parse:** Decode canonical ULEB128 `codec_id` from `card_body[0..]` (refusing non-canonical encodings, > 8 bytes, or values > `2^53 - 1`).
   - If `codec_id == 0`: require at least 32 remaining bytes; `codec_ref = { sha256: next 32 bytes }`, `codec_input = remaining bytes`.
   - If `codec_id` in `120..127`: refuse outright (reserved hash-addressed codec codepoint).
   - Otherwise (`1..119` or `>= 128`): `codec_ref = { id: codec_id }`, `codec_input = remaining bytes`.

## 8. Complete table of defined and reserved tags

### 8.1 Authentication wrapper tags (byte 2 after `0x80 0x00`)

| Tag | Constant (`src/card.ts`) | Status | Behavior on encounter |
|---|---|---|---|
| `0x00` | — | Reserved | MUST refuse outright |
| `0x01` | `ENVELOPE_HASH_LISTED` | Defined | Hash-listed card ([`spec/auth.md`](auth.md#2-hash-listed-cards-0x80-0x00-0x01)) |
| `0x02` | `ENVELOPE_SIGNED` | Defined | Signed card ([`spec/auth.md`](auth.md#3-signed-cards-0x80-0x00-0x02)) |
| `0x03..0xFF` | — | Reserved | MUST refuse outright |

### 8.2 Signed-card `key_ref` tags

| Tag | Kind | Layout | Status | Behavior on encounter |
|---|---|---|---|---|
| `0x00` | `iss-kid` | `0x00 \|\| iss_len(1 B) \|\| iss_utf8 \|\| kid_prefix(8 B)` | Defined | Match `kidPrefix8` in issuer JWKS |
| `0x01` | `key-hint` | `0x01 \|\| hint(8 B)` | Defined | Match `keyHint8(pub)` in local/supplied JWKS |
| `0x02..0xFF` | — | — | Reserved | MUST refuse outright |

### 8.3 Signed-card `bind_kind` tags

| Tag | Constant (`src/card.ts`) | Layout | Status | Behavior on encounter |
|---|---|---|---|---|
| `0x00` | `BIND_NONE` | `0x00` (1 B) | Defined | Standalone signed card |
| `0x01` | `BIND_TO_CARD` | `0x01 \|\| bound_card_sha256(32 B)` (33 B) | Defined | Bound to `SHA-256(bound_card_body)` |
| `0x02..0xFF` | — | — | Reserved | MUST refuse outright |

### 8.4 Signed-card `alg_id` values

Wire-tag index for signed-card `alg_id` (see [`spec/auth.md`](auth.md#32-algorithm-agility-alg_id) for algorithm specifications, signature and public-key sizes, and reader `allowedAlgs` / `allowedLinkedAlgs` policies):

| `alg_id` | Constant (`AUTH_ALG`) | Status | Wire & reader behavior |
|---:|---|---|---|
| `0` | — | Reserved | Parses cleanly; reader marks caution (`unsupported-alg`) |
| `1` | `ML_DSA_65` | Active default (post-quantum) | Verifies per [`spec/auth.md`](auth.md#32-algorithm-agility-alg_id) |
| `2` | `ES256` | Reserved | Parses cleanly; reader marks caution (`unsupported-alg`) |
| `3` | `ED25519` | Reserved | Parses cleanly; reader marks caution (`unsupported-alg`) |
| `4` | `ES384` | Active (classical transitional, inline QR) | Verifies when permitted by reader policy; otherwise caution (`unsupported-alg`) |
| `5..255` | — | Reserved (future algorithms) | Parses cleanly; reader marks caution (`unsupported-alg`) |

### 8.5 Codec reference codepoints (`codec_id`)

| `codec_id` | Wire encoding | Meaning | Status | Behavior on encounter |
|---|---|---|---|---|
| `0` | `0x00 \|\| sha256(32 B)` | Hash-addressed codec (`SHA-256`, 0 extra tag bytes) | Defined | Verify 32-byte SHA-256 digest of codec WASM |
| `1..119` | `0x01..0x77` (1 B) | 1-byte registered codec IDs (`1` = built-in `raw` bytes, `2` = unified `shc2-merkle` Merkle v1 engine; `2` = retired `fhir-generic`) | Defined | Built-in (`1`) or look up in `registry.json` and verify digest pins |
| `120..126` | `0x78..0x7E \|\| digest` | 7 dedicated future 1-byte hash-addressed codec algorithms | Reserved (forbidden in `registry.json`) | MUST refuse outright |
| `127` | `0x7F \|\| hash_alg_id(1 B) \|\| digest` | Extensible hash-addressed escape (MUST NOT duplicate `{0, 120..126}`) | Reserved (forbidden in `registry.json`) | MUST refuse outright |
| `>= 128` (`<= 2^53 - 1`, max 8 B) | Multi-byte canonical ULEB128 | Multi-byte registered codec IDs | Defined | Look up in `registry.json` and verify digest pins |

Note the intentional distinction: an unknown structural tag (`envelope tag`, `key_ref` tag, `bind_kind` tag, reserved `codec_id` in `120..127`), non-canonical/overflowing ULEB128, or invalid `iss_utf8` makes the framing unparseable or unsafe and is refused outright ([`spec/reader.md`](reader.md#4-outright-refusals)), whereas an unrecognized or policy-disallowed `alg_id` has a self-delimited `sig_len` so the envelope parses cleanly and the reader reports `"Signed, but the signature could not be checked."` ([`spec/reader.md`](reader.md#2-trust-states-and-label-wording)).

## 9. Test vectors

Executable test vectors covering unsigned registered cards, unsigned hash-addressed cards, bad checks, non-canonical LEB128, and reserved tag refusals live in [`spec/vectors/card.json`](vectors/card.json).
