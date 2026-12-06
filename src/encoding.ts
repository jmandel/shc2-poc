// Shared browser- and Bun-safe binary encoding helpers (zero dependencies).
// Leaf module imported across card, transport, host, auth, shl, registry-core, and wasm-loader.

const B64U = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const HEX_CHARS = "0123456789abcdef";

function b64uSextet(code: number): number {
  if (code >= 65 && code <= 90) return code - 65; // A-Z
  if (code >= 97 && code <= 122) return code - 97 + 26; // a-z
  if (code >= 48 && code <= 57) return code - 48 + 52; // 0-9
  if (code === 45) return 62; // -
  if (code === 95) return 63; // _
  return -1;
}

/** Encodes bytes as unpadded canonical base64url (RFC 4648 §5). */
export function b64uEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out +=
      B64U[n >> 18]! +
      B64U[(n >> 12) & 63]! +
      (i + 1 < bytes.length ? B64U[(n >> 6) & 63]! : "") +
      (i + 2 < bytes.length ? B64U[n & 63]! : "");
  }
  return out;
}

/**
 * Decodes unpadded canonical base64url (RFC 4648 §5).
 * Strictly rejects impossible lengths (`len % 4 === 1`), non-base64url characters,
 * and non-zero trailing padding bits.
 */
export function b64uDecode(text: string): Uint8Array {
  const rem = text.length % 4;
  if (rem === 1) {
    throw new Error("invalid base64url string: impossible length");
  }
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let bits = 0;
  let held = 0;
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    const v = b64uSextet(text.charCodeAt(i));
    if (v < 0) {
      throw new Error("invalid base64url string: character is not base64url");
    }
    held = (held << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (held >> bits) & 0xff;
    }
  }
  if (bits > 0 && (held & ((1 << bits) - 1)) !== 0) {
    throw new Error("invalid base64url string: not in canonical form (non-zero trailing padding bits)");
  }
  return out;
}

/** Encodes bytes as lowercase hexadecimal. */
export function hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    out += HEX_CHARS[b >> 4]! + HEX_CHARS[b & 0x0f]!;
  }
  return out;
}

/** Decodes an even-length hexadecimal string (case-insensitive, trimmed) into bytes. */
export function hexToBytes(s: string): Uint8Array {
  const clean = s.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`invalid hex string (length ${clean.length})`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Concatenates zero or more byte slices into a single newly allocated `Uint8Array`. */
export function concatBytes(...parts: Uint8Array[]): Uint8Array {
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

/**
 * Narrows a `Uint8Array` to `Uint8Array<ArrayBuffer>` (satisfying Web Crypto,
 * `WebAssembly.compile`, `Blob`, and `Response` `BufferSource` overloads).
 * Zero-copy when backed by an `ArrayBuffer`; copies into a fresh `ArrayBuffer`
 * if backed by a `SharedArrayBuffer`.
 */
export function asBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/** Minimal `fetch`-compatible callable signature (does not require Bun's `fetch.preconnect`). */
export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
