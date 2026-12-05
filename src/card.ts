// A dense card is a codec reference, that codec's input, and a 2-byte check — optionally wrapped
// in a Russian-doll outer authentication envelope (Protocol v0.2).
//
// Layer 1 (unsigned / v0.1, 100% backward compatible):
//   codec reference   a canonical LEB128 unsigned integer: the codec's id in the registry.
//                     Ids 1..127 take one byte, ids up to 16,383 take two, and so on.
//                     The value 0 means "not registered": the 32-byte SHA-256 of the module follows.
//   codec input       every byte between the reference and the check, passed to the codec untouched.
//   check             the first 2 bytes of the SHA-256 of everything before it. A card that was cut
//                     short or altered is refused before any codec runs (1 in 65,536 slips through).
//
// Layer 2 (outer auth envelopes, v0.2):
//   Uses the 2-byte non-canonical LEB128 prefix `0x80 0x00`, which can NEVER start any valid v0.1
//   card (0 is encoded as `0x00`, and every canonical multi-byte LEB128 has a non-zero final byte):
//   - Mode E (0x80 0x00 0x01) — Online Issuer Hash Check:
//       0x80 0x00 0x01 || iss_len(1 B) || iss_utf8(implicit https://) || salt(16 B) || inner_body || check(2 B)
//   - Mode D (0x80 0x00 0x02) — Inline Agile Signature (standalone or preview-bound):
//       0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| preview_sha256(32 B)]
//       || sig_len(LEB128) || sig(sig_len B) || inner_body || check(2 B)

import { sha256Sync } from "./sha256.ts";

/** Bytes a card adds at the end as a truncation/corruption check. */
export const CHECK_BYTES = 2;

/** Outer authentication envelope tags following the non-canonical LEB128 prefix 0x80 0x00. */
export const AUTH_TAG_HASH_CHECK = 0x01;
export const AUTH_TAG_INLINE_SIG = 0x02;

/** Mode D preview-binding tags (`bind_kind`). */
export const AUTH_BIND_NONE = 0x00;
export const AUTH_BIND_PREVIEW_SHA256 = 0x01;

/** Registered signature algorithm IDs for Mode D inline signatures. */
export const AUTH_ALG = {
  ML_DSA_65: 1,
  ES256: 2,
  ED25519: 3,
} as const;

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

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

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
      return { value, next: at };
    }
    if (at - start >= 8) throw new Error(`${label} is too large`);
  }
}

function normalizeIssForWire(iss: string): Uint8Array {
  const stripped = iss.replace(/^https:\/\//i, "").replace(/\/+$/, "");
  const bytes = enc.encode(stripped);
  if (bytes.length < 1 || bytes.length > 255) {
    throw new Error("issuer must be 1..255 UTF-8 bytes");
  }
  return bytes;
}

/** Encodes a `Card` into its inner body (`codec_ref || codec_input`, without the trailing 2-byte check). */
export function packInnerBody(card: Card): Uint8Array {
  let head: number[];
  if ("id" in card.codec) {
    if (card.codec.id < 1) throw new Error("registered codec ids start at 1");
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
  if (id !== 0) return { codec: { id }, input: bytes.subarray(at) };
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

/** Parses an unsigned v0.1 card (`codec_ref || input || check(2 B)`). */
export function parse(card: Uint8Array): Card {
  const bytes = verifyAndStripCheck(card);
  let id = 0, at = 0;
  for (let scale = 1; ; scale *= 128) {
    const b = bytes[at++];
    if (b === undefined) throw new Error("truncated codec reference");
    id += (b & 0x7f) * scale;
    if (!(b & 0x80)) {
      // One spelling per id: no padded forms such as 0x81 0x00 or 0x80 0x00.
      if (at > 1 && b === 0) throw new Error("codec id is not in its shortest form");
      break;
    }
    if (at >= 8) throw new Error("codec id is too large");
  }
  if (id !== 0) return { codec: { id }, input: bytes.subarray(at) };
  if (bytes.length < at + 32) throw new Error("truncated codec hash");
  return { codec: { sha256: bytes.subarray(at, at + 32) }, input: bytes.subarray(at + 32) };
}

/** Encodes a Mode D key reference (`0x00 || iss_len || iss || kid8` or `0x01 || hint8`). */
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
    const iss = dec.decode(bytes.subarray(start + 2, issEnd));
    const kidPrefix = bytes.subarray(issEnd, end);
    return { keyRef: { kind: "iss-kid", iss, kidPrefix }, keyRefBytes: bytes.subarray(start, end), next: end };
  }
  if (tag === 0x01) {
    const end = start + 9;
    if (end > bytes.length) throw new Error("truncated key_ref (key-hint)");
    const hint = bytes.subarray(start + 1, end);
    return { keyRef: { kind: "key-hint", hint }, keyRefBytes: bytes.subarray(start, end), next: end };
  }
  throw new Error(`unsupported key_ref tag 0x${tag.toString(16)}`);
}

/** Encodes the Mode D preview-binding field: `0x00` (standalone) or `0x01 || preview_sha256(32 B)`. */
export function encodeBindBytes(bindsSha256?: Uint8Array): Uint8Array {
  if (bindsSha256 === undefined) return Uint8Array.of(AUTH_BIND_NONE);
  if (bindsSha256.length !== 32) {
    throw new Error(`bindsSha256 must be 32 bytes, got ${bindsSha256.length}`);
  }
  return concatBytes(Uint8Array.of(AUTH_BIND_PREVIEW_SHA256), bindsSha256);
}

function decodeBindBytes(
  bytes: Uint8Array,
  start: number,
): { bindsSha256?: Uint8Array; bindBytes: Uint8Array; next: number } {
  const bindKind = bytes[start];
  if (bindKind === undefined) throw new Error("truncated bind_kind");
  if (bindKind === AUTH_BIND_NONE) {
    return { bindsSha256: undefined, bindBytes: bytes.subarray(start, start + 1), next: start + 1 };
  }
  if (bindKind === AUTH_BIND_PREVIEW_SHA256) {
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

/** Domain-separated Mode E hash-bucket input: `"shc2-hash-v1\0" || salt(16 B) || rawBody`. */
export function buildHashDigestInput(salt: Uint8Array, rawBody: Uint8Array): Uint8Array {
  if (salt.length !== 16) throw new Error("salt must be 16 bytes");
  return concatBytes(HASH_DOMAIN, salt, rawBody);
}

/**
 * Domain-separated Mode D signature input:
 * `"shc2-sig-v1\0" || alg_id(1 B) || key_ref_bytes || bind_bytes || inner_card_body`
 * where `bind_bytes` is `0x00` (standalone) or `0x01 || preview_sha256(32 B)`.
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
 * Mode E — Packs an online issuer hash-check envelope:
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
  head[0] = 0x80;
  head[1] = 0x00;
  head[2] = AUTH_TAG_HASH_CHECK;
  head[3] = issBytes.length;
  head.set(issBytes, 4);
  head.set(opts.salt, 4 + issBytes.length);
  return appendCheck(concatBytes(head, rawBody));
}

/**
 * Mode D — Packs an inline agile signature envelope (standalone or preview-bound):
 * `0x80 0x00 0x02 || alg_id(1 B) || key_ref || bind_kind(1 B) [|| preview_sha256(32 B)] || sig_len(LEB128) || sig(sig_len B) || inner_card_body || check(2 B)`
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
  const prefix = Uint8Array.of(0x80, 0x00, AUTH_TAG_INLINE_SIG, opts.algId);
  return appendCheck(concatBytes(prefix, keyRefBytes, bindBytes, sigLenBytes, opts.sig, rawBody));
}

/** Alias for `packAuthInline`. */
export const packAuthSigned = packAuthInline;

/**
 * Parses either an unsigned v0.1 card or a v0.2 Russian-doll auth envelope (Mode E / Mode D).
 * Always verifies the outer 2-byte SHA-256 check first.
 */
export function parseEnvelope(bytes: Uint8Array): ParsedEnvelope {
  const body = verifyAndStripCheck(bytes);

  // Check for the non-canonical LEB128 sentinel `0x80 0x00`.
  if (body.length >= 2 && body[0] === 0x80 && body[1] === 0x00) {
    const tag = body[2];
    if (tag === undefined) throw new Error("truncated auth envelope tag");

    if (tag === AUTH_TAG_HASH_CHECK) {
      const issLen = body[3];
      if (issLen === undefined || issLen === 0) throw new Error("invalid auth issuer length");
      const issEnd = 4 + issLen;
      const saltEnd = issEnd + 16;
      if (saltEnd >= body.length) throw new Error("truncated hash-check auth envelope");
      const iss = dec.decode(body.subarray(4, issEnd));
      const salt = body.subarray(issEnd, saltEnd);
      const rawBody = body.subarray(saltEnd);
      const inner = parseInnerBody(rawBody);
      const digestInput = buildHashDigestInput(salt, rawBody);
      return {
        auth: { kind: "hash-bucket", iss, salt, digestInput },
        inner: { ...inner, rawBody },
      };
    }

    if (tag === AUTH_TAG_INLINE_SIG) {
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

  // Standard unsigned v0.1 card (Mode A, or Mode F when codec output includes shlink).
  const inner = parseInnerBody(body);
  return {
    auth: { kind: "none" },
    inner: { ...inner, rawBody: body },
  };
}
