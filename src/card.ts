// A dense card is a codec reference, that codec's input, and a 2-byte check — optionally wrapped
// in an outer authentication wrapper (Protocol v0.2).
//
// Unsigned card (v0.1, 100% backward compatible):
//   codec reference   a canonical LEB128 unsigned integer: the codec's id in the registry.
//                     Ids 1..127 take one byte, ids up to 16,383 take two, and so on.
//                     The value 0 means "hash-addressed": the 32-byte SHA-256 of the module follows.
//   codec input       every byte between the reference and the check, passed to the codec untouched.
//   check             the first 2 bytes of the SHA-256 of everything before it. A card that was cut
//                     short or altered is refused before any codec runs (1 in 65,536 slips through).
//
// Authentication wrappers (v0.2):
//   Use the 2-byte non-canonical LEB128 sentinel `0x80 0x00`, which can NEVER start any valid
//   unsigned card (0 is encoded as `0x00`, and every canonical multi-byte LEB128 has a non-zero
//   final byte):
//   - Hash-listed card (0x80 0x00 0x01):
//       0x80 0x00 0x01 || iss_len(1 B) || iss_utf8(implicit https://) || salt(16 B) || inner_body || check(2 B)
//   - Signed card (0x80 0x00 0x02) — standalone or bound to another card's body:
//       0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| bound_card_sha256(32 B)]
//       || sig_len(LEB128) || sig(sig_len B) || inner_body || check(2 B)

import { concatBytes } from "./encoding.ts";
import { sha256Sync } from "./sha256.ts";

/** Bytes a card adds at the end as a truncation/corruption check. */
export const CHECK_BYTES = 2;

/** Registered codec ID for the unified Merkle v1 (`SH2`) codec. */
export const MERKLE_CODEC_ID = 2;

/** 3-byte ASCII magic (`"SH2"`) introducing a Merkle v1 card payload (`SPEC.md` §4). */
export const MERKLE_MAGIC = Uint8Array.of(0x53, 0x48, 0x32);

/** Returns `true` when `bytes` begins with the 3-byte `"SH2"` Merkle v1 card magic. */
export function isMerklePayload(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === MERKLE_MAGIC[0] &&
    bytes[1] === MERKLE_MAGIC[1] &&
    bytes[2] === MERKLE_MAGIC[2]
  );
}

/**
 * Returns `true` when a parsed SHC2 `Card` carries a Merkle v1 (`SH2`) payload.
 * Requires the 3-byte `"SH2"` magic so retired non-`SH2` legacy v0 cards carrying
 * codec id `2` continue to fall through to the exact legacy demo-QR viewer shim.
 */
export function isMerkleCard(card: Card): boolean {
  return isMerklePayload(card.input);
}

/** Reserved codec IDs for future hash-addressed algorithms (SHA-3-256, BLAKE3-256, etc.). */
export const RESERVED_HASH_CODEC_ID_MIN = 120;
export const RESERVED_HASH_CODEC_ID_MAX = 127;

/** Returns `true` when `id` falls in the reserved hash-addressed codec ID range (`120..127`). */
export function isReservedHashCodecId(id: number): boolean {
  return Number.isInteger(id) && id >= RESERVED_HASH_CODEC_ID_MIN && id <= RESERVED_HASH_CODEC_ID_MAX;
}

/** Non-canonical LEB128 2-byte sentinel prefix introducing an authentication wrapper. */
export const ENVELOPE_SENTINEL_0 = 0x80;
export const ENVELOPE_SENTINEL_1 = 0x00;

/** Authentication wrapper kind tags following the sentinel `0x80 0x00`. */
export const ENVELOPE_HASH_LISTED = 0x01;
export const ENVELOPE_SIGNED = 0x02;

/** Signed-card binding tags (`bind_kind`). */
export const BIND_NONE = 0x00;
export const BIND_TO_CARD = 0x01;

/** Raw IEEE P1363 signature size (`r || s`) for ECDSA P-384 / SHA-384 (`AUTH_ALG.ES384`). */
export const ES384_SIG_BYTES = 96;

/** Uncompressed SEC1 public key size (`0x04 || x(48 B) || y(48 B)`) for ECDSA P-384 (`AUTH_ALG.ES384`). */
export const ES384_PK_BYTES = 97;

/** Registered signature algorithm IDs for signed cards. */
export const AUTH_ALG = {
  ML_DSA_65: 1,
  ES256: 2,
  ED25519: 3,
  ES384: 4,
} as const;

/** Human-readable algorithm name for a signed-card `alg_id`. */
export function authAlgName(algId: number): string {
  switch (algId) {
    case AUTH_ALG.ML_DSA_65:
      return "ML-DSA-65";
    case AUTH_ALG.ES256:
      return "ES256";
    case AUTH_ALG.ED25519:
      return "ED25519";
    case AUTH_ALG.ES384:
      return "ES384";
    default:
      return `alg-${algId}`;
  }
}

/** Returns `true` when `algId` is a post-quantum signature algorithm (`AUTH_ALG.ML_DSA_65`). */
export function isPostQuantumAlg(algId: number): boolean {
  return algId === AUTH_ALG.ML_DSA_65;
}

export type CodecRef = { id: number } | { sha256: Uint8Array };
export interface Card { codec: CodecRef; input: Uint8Array }

export type KeyRef =
  | { kind: "iss-kid"; iss: string; kidPrefix: Uint8Array }
  | { kind: "key-hint"; hint: Uint8Array };

export interface AuthInlineEnvelope {
  kind: "inline-sig";
  algId: number;
  keyRef: KeyRef;
  /** 32-byte SHA-256 of the offline QR preview's inner card body (`bind_kind = 0x01`), or `undefined` when standalone (`0x00`). */
  bindsSha256?: Uint8Array;
  sig: Uint8Array;
  sigInput: Uint8Array;
}

export type EnvelopeAuth =
  | { kind: "none" }
  | { kind: "hash-bucket"; iss: string; salt: Uint8Array; digestInput: Uint8Array }
  | AuthInlineEnvelope;

export interface ParsedEnvelope {
  auth: EnvelopeAuth;
  inner: Card & { rawBody: Uint8Array };
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

const HASH_DOMAIN = enc.encode("shc2-hash-v1\0");
const SIG_DOMAIN = enc.encode("shc2-sig-v1\0");

function encodeUleb128(value: number, label = "integer"): number[] {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative integer`);
  const out: number[] = [];
  do {
    const low = value % 128;
    value = Math.floor(value / 128);
    out.push(value ? low | 0x80 : low);
  } while (value);
  return out;
}

function decodeUleb128(bytes: Uint8Array, start: number, label: string): { value: number; next: number } {
  let value = 0;
  let at = start;
  for (let scale = 1; ; scale *= 128) {
    const b = bytes[at++];
    if (b === undefined) throw new Error(`truncated ${label}`);
    value += (b & 0x7f) * scale;
    if (!(b & 0x80)) {
      if (at - start > 1 && b === 0) throw new Error(`${label} is not in its shortest form`);
      if (!Number.isSafeInteger(value)) throw new Error(`${label} exceeds safe integer range`);
      return { value, next: at };
    }
    if (at - start >= 8) throw new Error(`${label} is too large`);
  }
}

/**
 * Validates an issuer identifier for wire encoding/parsing (implicit `https://`, bare host[/path]).
 * When `allowHttpsScheme` is `true` (used when packing), strips an optional leading `https://`
 * and trailing `/`. When `false` (default, used when parsing untrusted wire bytes), requires a
 * canonical bare HTTPS issuer with no scheme, leading/trailing slash, userinfo, query, fragment,
 * backslash, whitespace/control characters, empty path segments, or dot segments.
 */
export function validateWireIss(iss: string, opts?: { allowHttpsScheme?: boolean }): string {
  if (typeof iss !== "string") throw new Error("issuer must be a string");
  let candidate = iss;
  const allowHttpsScheme = opts?.allowHttpsScheme ?? false;

  if (allowHttpsScheme) {
    if (/^https:\/\//i.test(candidate)) {
      candidate = candidate.slice("https://".length);
    }
    candidate = candidate.replace(/\/+$/, "");
  }

  if (candidate.length === 0) {
    throw new Error("issuer must not be empty");
  }
  if (/[\x00-\x20\x7f]/.test(candidate)) {
    throw new Error("issuer must not contain whitespace or control characters");
  }
  if (candidate.includes("://")) {
    throw new Error("issuer must not include a URL scheme");
  }
  if (candidate.startsWith("/") || candidate.endsWith("/")) {
    throw new Error("issuer must not start or end with '/'");
  }
  if (
    candidate.includes("@") ||
    candidate.includes("?") ||
    candidate.includes("#") ||
    candidate.includes("\\")
  ) {
    throw new Error("issuer must not contain userinfo, query, fragment, or backslash");
  }
  if (candidate.includes("//")) {
    throw new Error("issuer must not contain empty path segments");
  }

  const slashIdx = candidate.indexOf("/");
  if (slashIdx !== -1) {
    const segments = candidate.slice(slashIdx + 1).split("/");
    for (const seg of segments) {
      if (seg === "" || seg === "." || seg === "..") {
        throw new Error("issuer path must not contain empty or dot segments");
      }
    }
  }

  const bytes = enc.encode(candidate);
  if (bytes.length < 1 || bytes.length > 255) {
    throw new Error("issuer must be 1..255 UTF-8 bytes");
  }

  let url: URL;
  try {
    url = new URL(`https://${candidate}`);
  } catch {
    throw new Error(`invalid HTTPS issuer: "${iss}"`);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.hostname.length === 0
  ) {
    throw new Error(`invalid HTTPS issuer: "${iss}"`);
  }

  const authority = slashIdx === -1 ? candidate : candidate.slice(0, slashIdx);
  if (authority.length === 0 || authority.startsWith(":") || authority.endsWith(":")) {
    throw new Error(`invalid HTTPS issuer authority: "${iss}"`);
  }
  if (/[\x00-\x20\x7f\\/?#@]/.test(url.hostname)) {
    throw new Error(`invalid HTTPS issuer hostname: "${iss}"`);
  }

  return candidate;
}

function normalizeIssForWire(iss: string): Uint8Array {
  const stripped = validateWireIss(iss, { allowHttpsScheme: true });
  return enc.encode(stripped);
}

/** Encodes a `Card` into its inner body (`codec_ref || codec_input`, without the trailing 2-byte check). */
export function packInnerBody(card: Card): Uint8Array {
  let head: number[];
  if ("id" in card.codec) {
    if (card.codec.id < 1) throw new Error("registered codec ids start at 1");
    if (isReservedHashCodecId(card.codec.id)) {
      throw new Error(
        `codec id ${card.codec.id} is reserved for future hash-addressed algorithms (${RESERVED_HASH_CODEC_ID_MIN}..${RESERVED_HASH_CODEC_ID_MAX})`,
      );
    }
    head = encodeUleb128(card.codec.id, "codec id");
  } else {
    if (card.codec.sha256.length !== 32) throw new Error("a codec hash is 32 bytes");
    head = [0, ...card.codec.sha256];
  }
  const out = new Uint8Array(head.length + card.input.length);
  out.set(head);
  out.set(card.input, head.length);
  return out;
}

/** Parses an inner card body (`codec_ref || codec_input`, without the trailing 2-byte check). */
export function parseInnerBody(bytes: Uint8Array): Card {
  if (bytes.length < 1) throw new Error("truncated codec reference");
  const { value: id, next: at } = decodeUleb128(bytes, 0, "codec id");
  if (id !== 0) {
    if (isReservedHashCodecId(id)) {
      throw new Error(
        `codec id ${id} is reserved for future hash-addressed algorithms (${RESERVED_HASH_CODEC_ID_MIN}..${RESERVED_HASH_CODEC_ID_MAX})`,
      );
    }
    return { codec: { id }, input: bytes.subarray(at) };
  }
  if (bytes.length < at + 32) throw new Error("truncated codec hash");
  return { codec: { sha256: bytes.subarray(at, at + 32) }, input: bytes.subarray(at + 32) };
}

function appendCheck(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + CHECK_BYTES);
  out.set(body);
  out.set(sha256Sync(body).subarray(0, CHECK_BYTES), body.length);
  return out;
}

function verifyAndStripCheck(card: Uint8Array): Uint8Array {
  if (card.length < 1 + CHECK_BYTES) throw new Error("card is too short");
  const body = card.subarray(0, card.length - CHECK_BYTES);
  const want = sha256Sync(body);
  for (let i = 0; i < CHECK_BYTES; i++) {
    if (card[body.length + i] !== want[i]) {
      throw new Error("card check failed: the card was cut short or altered");
    }
  }
  return body;
}

/** Packs an unsigned v0.1 card (`codec_ref || input || check(2 B)`). */
export function pack(card: Card): Uint8Array {
  return appendCheck(packInnerBody(card));
}

/** Packs an unsigned SHC2 card carrying a Merkle v1 (`SH2`) payload under codec ID `MERKLE_CODEC_ID` (`3`). */
export function packMerkleCard(sh2Bytes: Uint8Array): Uint8Array {
  if (!isMerklePayload(sh2Bytes)) {
    throw new Error("packMerkleCard requires valid SH2 Merkle card bytes (missing 'SH2' magic)");
  }
  return pack({ codec: { id: MERKLE_CODEC_ID }, input: sh2Bytes });
}

/** Parses an unsigned v0.1 card (`codec_ref || input || check(2 B)`). */
export function parse(card: Uint8Array): Card {
  return parseInnerBody(verifyAndStripCheck(card));
}

/** Encodes a signed-card key reference (`0x00 || iss_len || iss || kid8` or `0x01 || hint8`). */
export function encodeKeyRef(keyRef: KeyRef): Uint8Array {
  if (keyRef.kind === "iss-kid") {
    if (keyRef.kidPrefix.length !== 8) throw new Error("keyRef.kidPrefix must be 8 bytes");
    const issBytes = normalizeIssForWire(keyRef.iss);
    const out = new Uint8Array(1 + 1 + issBytes.length + 8);
    out[0] = 0x00;
    out[1] = issBytes.length;
    out.set(issBytes, 2);
    out.set(keyRef.kidPrefix, 2 + issBytes.length);
    return out;
  }
  if (keyRef.hint.length !== 8) throw new Error("keyRef.hint must be 8 bytes");
  const out = new Uint8Array(9);
  out[0] = 0x01;
  out.set(keyRef.hint, 1);
  return out;
}

function decodeKeyRef(bytes: Uint8Array, start: number): { keyRef: KeyRef; keyRefBytes: Uint8Array; next: number } {
  const tag = bytes[start];
  if (tag === undefined) throw new Error("truncated key_ref");
  if (tag === 0x00) {
    const issLen = bytes[start + 1];
    if (issLen === undefined || issLen === 0) throw new Error("invalid key_ref issuer length");
    const issEnd = start + 2 + issLen;
    const end = issEnd + 8;
    if (end > bytes.length) throw new Error("truncated key_ref (iss-kid)");
    const iss = validateWireIss(dec.decode(bytes.subarray(start + 2, issEnd)), { allowHttpsScheme: false });
    const kidPrefix = bytes.subarray(issEnd, end);
    return { keyRef: { kind: "iss-kid", iss, kidPrefix }, keyRefBytes: bytes.subarray(start, end), next: end };
  }
  if (tag === 0x01) {
    const end = start + 9;
    if (end > bytes.length) throw new Error("truncated key_ref (key-hint)");
    const hint = bytes.subarray(start + 1, end);
    return { keyRef: { kind: "key-hint", hint }, keyRefBytes: bytes.subarray(start, end), next: end };
  }
  throw new Error(`unsupported reserved key_ref tag 0x${tag.toString(16)}`);
}

/** Encodes the signed-card binding field: `0x00` (standalone) or `0x01 || bound_card_sha256(32 B)`. */
export function encodeBindBytes(bindsSha256?: Uint8Array): Uint8Array {
  if (bindsSha256 === undefined) return Uint8Array.of(BIND_NONE);
  if (bindsSha256.length !== 32) {
    throw new Error(`bindsSha256 must be 32 bytes, got ${bindsSha256.length}`);
  }
  return concatBytes(Uint8Array.of(BIND_TO_CARD), bindsSha256);
}

function decodeBindBytes(
  bytes: Uint8Array,
  start: number,
): { bindsSha256?: Uint8Array; bindBytes: Uint8Array; next: number } {
  const bindKind = bytes[start];
  if (bindKind === undefined) throw new Error("truncated bind_kind");
  if (bindKind === BIND_NONE) {
    return { bindsSha256: undefined, bindBytes: bytes.subarray(start, start + 1), next: start + 1 };
  }
  if (bindKind === BIND_TO_CARD) {
    const end = start + 1 + 32;
    if (end > bytes.length) throw new Error("truncated preview binding sha256");
    return {
      bindsSha256: bytes.subarray(start + 1, end),
      bindBytes: bytes.subarray(start, end),
      next: end,
    };
  }
  throw new Error(`unsupported bind_kind 0x${bindKind.toString(16)}`);
}

/** Domain-separated hash-listed card digest input: `"shc2-hash-v1\0" || salt(16 B) || rawBody`. */
export function buildHashDigestInput(salt: Uint8Array, rawBody: Uint8Array): Uint8Array {
  if (salt.length !== 16) throw new Error("salt must be 16 bytes");
  return concatBytes(HASH_DOMAIN, salt, rawBody);
}

/**
 * Domain-separated signed-card signature input:
 * `"shc2-sig-v1\0" || alg_id(1 B) || key_ref_bytes || bind_bytes || inner_card_body`
 * where `bind_bytes` is `0x00` (standalone) or `0x01 || bound_card_sha256(32 B)`.
 */
export function buildInlineSigInput(
  algId: number,
  keyRef: KeyRef | Uint8Array,
  innerBody: Uint8Array,
  bindsSha256?: Uint8Array,
): Uint8Array {
  if (!Number.isInteger(algId) || algId < 0 || algId > 255) throw new Error("algId must be 0..255");
  const keyRefBytes = keyRef instanceof Uint8Array ? keyRef : encodeKeyRef(keyRef);
  const bindBytes = encodeBindBytes(bindsSha256);
  return concatBytes(SIG_DOMAIN, Uint8Array.of(algId), keyRefBytes, bindBytes, innerBody);
}

/**
 * Packs a hash-listed card authentication wrapper:
 * `0x80 0x00 0x01 || iss_len(1 B) || iss_utf8(implicit https://) || salt(16 B) || inner_card_body || check(2 B)`
 */
export function packAuthHashCheck(opts: {
  iss: string;
  salt: Uint8Array;
  inner: Card | Uint8Array;
}): Uint8Array {
  if (opts.salt.length !== 16) throw new Error("salt must be 16 bytes");
  const issBytes = normalizeIssForWire(opts.iss);
  const rawBody = opts.inner instanceof Uint8Array ? opts.inner : packInnerBody(opts.inner);
  parseInnerBody(rawBody); // validate inner body structure before packing
  const head = new Uint8Array(3 + 1 + issBytes.length + 16);
  head[0] = ENVELOPE_SENTINEL_0;
  head[1] = ENVELOPE_SENTINEL_1;
  head[2] = ENVELOPE_HASH_LISTED;
  head[3] = issBytes.length;
  head.set(issBytes, 4);
  head.set(opts.salt, 4 + issBytes.length);
  return appendCheck(concatBytes(head, rawBody));
}

/**
 * Packs a signed-card authentication wrapper (standalone or bound to another card's body):
 * `0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| bound_card_sha256(32 B)] || sig_len(LEB128) || sig(sig_len B) || inner_card_body || check(2 B)`
 */
export function packAuthInline(opts: {
  algId: number;
  keyRef: KeyRef;
  bindsSha256?: Uint8Array;
  sig: Uint8Array;
  inner: Card | Uint8Array;
}): Uint8Array {
  if (!Number.isInteger(opts.algId) || opts.algId < 0 || opts.algId > 255) {
    throw new Error("algId must be an integer 0..255");
  }
  if (opts.sig.length < 1) throw new Error("signature must be non-empty");
  const keyRefBytes = encodeKeyRef(opts.keyRef);
  const bindBytes = encodeBindBytes(opts.bindsSha256);
  const sigLenBytes = Uint8Array.from(encodeUleb128(opts.sig.length, "sig_len"));
  const rawBody = opts.inner instanceof Uint8Array ? opts.inner : packInnerBody(opts.inner);
  parseInnerBody(rawBody); // validate inner body structure before packing
  const prefix = Uint8Array.of(ENVELOPE_SENTINEL_0, ENVELOPE_SENTINEL_1, ENVELOPE_SIGNED, opts.algId);
  return appendCheck(concatBytes(prefix, keyRefBytes, bindBytes, sigLenBytes, opts.sig, rawBody));
}

/** Alias for `packAuthInline`. */
export const packAuthSigned = packAuthInline;

/**
 * Parses either an unsigned card or an authentication-wrapped card (hash-listed or signed).
 * Always verifies the outer 2-byte SHA-256 check first, and rejects any reserved
 * envelope tag, key_ref tag, or bind_kind tag.
 */
export function parseEnvelope(bytes: Uint8Array): ParsedEnvelope {
  const body = verifyAndStripCheck(bytes);

  // Check for the non-canonical LEB128 sentinel `0x80 0x00`.
  if (body.length >= 2 && body[0] === ENVELOPE_SENTINEL_0 && body[1] === ENVELOPE_SENTINEL_1) {
    const tag = body[2];
    if (tag === undefined) throw new Error("truncated auth envelope tag");

    if (tag === ENVELOPE_HASH_LISTED) {
      const issLen = body[3];
      if (issLen === undefined || issLen === 0) throw new Error("invalid auth issuer length");
      const issEnd = 4 + issLen;
      const saltEnd = issEnd + 16;
      if (saltEnd >= body.length) throw new Error("truncated hash-check auth envelope");
      const iss = validateWireIss(dec.decode(body.subarray(4, issEnd)), { allowHttpsScheme: false });
      const salt = body.subarray(issEnd, saltEnd);
      const rawBody = body.subarray(saltEnd);
      const inner = parseInnerBody(rawBody);
      const digestInput = buildHashDigestInput(salt, rawBody);
      return {
        auth: { kind: "hash-bucket", iss, salt, digestInput },
        inner: { ...inner, rawBody },
      };
    }

    if (tag === ENVELOPE_SIGNED) {
      const algId = body[3];
      if (algId === undefined) throw new Error("truncated inline-sig alg_id");
      const { keyRef, keyRefBytes, next: afterKeyRef } = decodeKeyRef(body, 4);
      const { bindsSha256, next: afterBind } = decodeBindBytes(body, afterKeyRef);
      const { value: sigLen, next: sigStart } = decodeUleb128(body, afterBind, "sig_len");
      if (sigLen < 1) throw new Error("inline signature cannot be empty");
      const sigEnd = sigStart + sigLen;
      if (sigEnd >= body.length) throw new Error("truncated inline-sig auth envelope");
      const sig = body.subarray(sigStart, sigEnd);
      const rawBody = body.subarray(sigEnd);
      const inner = parseInnerBody(rawBody);
      const sigInput = buildInlineSigInput(algId, keyRefBytes, rawBody, bindsSha256);
      return {
        auth: {
          kind: "inline-sig",
          algId,
          keyRef,
          ...(bindsSha256 ? { bindsSha256 } : {}),
          sig,
          sigInput,
        },
        inner: { ...inner, rawBody },
      };
    }

    throw new Error(`unsupported auth envelope tag 0x${tag.toString(16)}`);
  }

  // Standard unsigned card.
  const inner = parseInnerBody(body);
  return {
    auth: { kind: "none" },
    inner: { ...inner, rawBody: body },
  };
}
