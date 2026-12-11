# Transport: Bytes, QR Text, and Link Text

Standing: Normative

This specification defines how raw card bytes are encoded into QR text for optical scanning and into link text for messaging or clipboard transfer. Reference implementation: [`src/transport.ts`](../src/transport.ts) and [`src/qr.ts`](../src/qr.ts).

## 1. QR digit coding (7 bytes → 17 decimal digits)

QR numeric mode encodes three decimal digits in 10 bits, achieving 98.8% of raw byte capacity while remaining plain ASCII text passed intact by cameras, OS scanners, and URI handlers.

### 1.1 Encoding bytes to digits

Given a byte array of length `N`:

1. Partition the bytes into consecutive 7-byte blocks, followed by an optional final tail block of length `r = N mod 7` (`0 <= r <= 6`).
2. Interpret each block of `k` bytes (`1 <= k <= 7`) as an unsigned big-endian integer `V` in `[0, 2^(8k) - 1]`.
3. Format `V` in base 10, left-padded with ASCII `'0'` to the exact digit count for `k`:

| Block bytes `k` | Digit count `d` | Maximum value `2^(8k) - 1` | Decimal ceiling `10^d - 1` |
|---:|---:|---:|---:|
| 0 | 0 | — | — |
| 1 | 3 | 255 | 999 |
| 2 | 5 | 65,535 | 99,999 |
| 3 | 8 | 16,777,215 | 99,999,999 |
| 4 | 10 | 4,294,967,295 | 9,999,999,999 |
| 5 | 13 | 1,099,511,627,775 | 9,999,999,999,999 |
| 6 | 15 | 281,474,976,710,655 | 999,999,999,999,999 |
| 7 | 17 | 72,057,594,037,927,935 | 99,999,999,999,999,999 |

`TAIL_DIGITS = [0, 3, 5, 8, 10, 13, 15]` is the smallest `d` for each `k` such that `10^d >= 256^k`. Leading zero bytes are preserved by fixed-width zero-padding.

### 1.2 Decoding digits to bytes

A decoder MUST validate and reject invalid digit strings before passing bytes onward:

1. Every character MUST be an ASCII decimal digit (`'0'..'9'`). Any other character MUST be rejected.
2. Let `rem = digits.length mod 17`. `rem` MUST appear in `[0, 3, 5, 8, 10, 13, 15]`. Any other remainder (1, 2, 4, 6, 7, 9, 11, 12, 14, 16) is an impossible length and MUST be rejected.
3. For each 17-digit block (decoding to 7 bytes) and the optional final tail block of `rem` digits (decoding to `k = TAIL_DIGITS.indexOf(rem)` bytes):
   - Parse the block as a non-negative integer `V`.
   - If `V >= 2^(8k)` (equivalently `V >> (8 * k) != 0`), the block is out of range and MUST be rejected.
   - Emit `V` as `k` big-endian bytes.

## 2. QR text prefixes

The scheme identifier is lowercase `shc2:/` (lowercase is required because mobile OS URI dispatchers match schemes case-sensitively).

Two QR text forms are defined:

1. **Bare scheme form** (for dedicated scanners and app-to-app scanning):
   ```text
   shc2:/<digits>
   ```
2. **Viewer-prefixed form** (for generic phone cameras):
   ```text
   https://<viewer-host>/<optional-path>#shc2:/<digits>
   ```
   For example, `https://lab.smarthealth.cards/#shc2:/<digits>`. Because the card sits inside the URI fragment (`#`), browsers do not transmit the card bytes in the HTTP request to the viewer origin.

### 2.1 QR symbol segmentation

A QR symbol encoder MUST split QR text into two ISO/IEC 18004 segments:

1. A **byte-mode** segment containing the prefix up to and including `shc2:/` (e.g., `shc2:/` or `https://lab.smarthealth.cards/#shc2:/`).
2. A **numeric-mode** segment containing `<digits>`.

Encoding the entire text in byte mode would more than double the bit cost of the digits and MUST NOT be used.

## 3. Link text (`shc2:/b/`)

Decimal digits are optimal inside a QR numeric segment, but expand bytes by ~2.43 characters per byte in plain text. For links that are copied, pasted, emailed, or messaged — and **never** for QR symbols — a card MAY be encoded in unpadded base64url (RFC 4648 §5, alphabet `A-Z`, `a-z`, `0-9`, `-`, `_`, ~1.33 characters per byte):

```text
[<viewer-prefix>]shc2:/b/<unpadded-base64url>
```

For example: `https://lab.smarthealth.cards/#shc2:/b/<base64url>` or bare `shc2:/b/<base64url>`.

### 3.1 Canonical base64url rules

A decoder MUST enforce strict canonical unpadded base64url:

1. `length mod 4` MUST NOT equal `1`.
2. Every character MUST belong to the 64-character base64url alphabet (`=`, `+`, `/`, and whitespace are rejected).
3. Any trailing unused bits in the final base64url character MUST be zero. Non-canonical trailing bits MUST be rejected.

## 4. Universal text parsing (`cardBytesFromText`)

A reader accepting scanned or pasted text MUST locate the first occurrence of `shc2:/`:

1. Everything before and including `shc2:/` is ignored (allowing any viewer URL prefix).
2. Trim leading/trailing ASCII whitespace after `shc2:/`.
3. If the remainder begins with `b/`, decode the characters after `b/` as canonical unpadded base64url (Section 3.1).
4. Otherwise, decode the remainder as a QR digit string (Section 1.2).

Because QR text always begins with a decimal digit (`'0'..'9'`) after `shc2:/` and link text begins with `'b'`, the two forms never collide.

## 5. QR capacity guidance

Maximum raw card byte capacity under this transport (byte-mode prefix segment + numeric-mode 7→17 digit segment, computed by [`src/qr.ts`](../src/qr.ts)):

| QR Version | Modules | Bare `shc2:/` (Level L) | Bare `shc2:/` (Level M) | Viewer-prefixed `https://lab.smarthealth.cards/#shc2:/` (Level L) | Viewer-prefixed (Level M) |
|---|---:|---:|---:|---:|---:|
| Version 10 | 57×57 | 260 B | 203 B | 229 B | 172 B |
| Version 22 | 105×105 | 983 B | 762 B | 952 B | 731 B |
| Version 25 | 117×117 | 1,250 B | 977 B | 1,219 B | 947 B |
| Version 30 | 137×137 | 1,703 B | 1,346 B | 1,673 B | 1,315 B |
| Version 32 | 145×145 | 1,921 B | 1,512 B | 1,890 B | 1,481 B |
| Version 40 | 177×177 | 2,910 B | 2,295 B | 2,879 B | 2,265 B |

Practical guidance for sending apps:

- Error correction **Level L** is RECOMMENDED for phone-to-phone scanning: at equal byte payload, Level M requires a higher QR version and smaller physical modules, and simulation evidence ([`research/scan-density.md`](../research/scan-density.md)) shows Level M does not reduce required camera pixels.
- Up to **Version 22-L** (952 B viewer-prefixed) is comfortably scannable across standard cameras; **Version 25-L** (1,219 B) is a typical working target; **Version 30-L** (1,673 B) requires sharp focus and higher resolution; **Version 40-L** (2,910 B bare / 2,879 B viewer-prefixed) is the hard physical ceiling of a single QR symbol under this transport.
- Unified Merkle v1 (`codec_id = 3`, `SH2`) payloads and built-in `raw` (`codec_id = 1`) payloads ride identically over this transport. When a full FHIR Bundle exceeds a target QR version band, sending apps MAY apply optional issuer-side `prepare()` and domain thinning upstream of lossless Merkle v1 encoding (`src/prepare.ts`, `src/budget.ts`), or offload the full record behind an embedded SMART Health Link (`{ bundle, shlink }`).
- Payloads larger than single-symbol QR capacity (including cards carrying an inline 3,309-byte `ML-DSA-65` signature) MUST use link text (`shc2:/b/`) or be delivered as a linked record ([`spec/linked-records.md`](linked-records.md)).

## 6. Test vectors

Executable test vectors covering bare QR text, viewer-prefixed QR text, link text, tail-block lengths, and malformed inputs live in [`spec/vectors/transport.json`](vectors/transport.json). End-to-end FHIR Codec (`SH2` / `MKV1`) wire vectors live in [`spec/fhir-codec/VECTORS.md`](fhir-codec/VECTORS.md).
