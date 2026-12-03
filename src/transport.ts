// Bytes <-> QR text with as little waste as the QR modes allow.
//
// Numeric mode stores 3 digits in 10 bits (3.33 bits per digit, against log2(10) = 3.32), so a
// digits-only string is a nearly lossless carrier for bits, and it is plain ASCII text that every
// scanner and URI handler passes through unchanged. The only question is how to turn bytes into
// digits. Health Cards 1.x maps each base64url character to two digits (90% of capacity). Here
// each 7-byte block becomes a 17-digit decimal number: 10^17 > 2^56, so it always fits, the
// arithmetic stays inside 64-bit integers, and 56 bits ride in 56.67 bits of QR (98.8%).

import { type QrCode, type QrSegment, encodeQr } from "./qr.ts";

/** Digits needed for a final block of 1..6 bytes: the smallest d with 10^d >= 256^n. */
const TAIL_DIGITS = [0, 3, 5, 8, 10, 13, 15];

export function bytesToDigits(bytes: Uint8Array): string {
  let out = "";
  for (let at = 0; at < bytes.length; at += 7) {
    const block = bytes.subarray(at, at + 7);
    let value = 0n;
    for (const b of block) value = (value << 8n) | BigInt(b);
    out += value.toString().padStart(block.length === 7 ? 17 : TAIL_DIGITS[block.length]!, "0");
  }
  return out;
}

export function digitsToBytes(digits: string): Uint8Array {
  if (!/^\d*$/.test(digits)) throw new Error("not a digit string");
  const tail = TAIL_DIGITS.indexOf(digits.length % 17);
  if (tail < 0) throw new Error("digit string has an impossible length");
  const out = new Uint8Array(Math.floor(digits.length / 17) * 7 + tail);
  for (let at = 0, o = 0; at < digits.length; at += 17, o += 7) {
    const size = Math.min(7, out.length - o);
    let value = BigInt(digits.slice(at, at + 17));
    if (value >> BigInt(8 * size)) throw new Error("digit block out of range");
    for (let i = size - 1; i >= 0; i--) { out[o + i] = Number(value & 0xffn); value >>= 8n; }
  }
  return out;
}

/** Working URI scheme: the second generation of shc:/. Lower case, because Android matches schemes case-sensitively. */
export const SCHEME = "shc2:/";
/** The default viewer. A prefixed code is VIEWER + SCHEME + digits; the part after "#" never reaches the server. */
export const VIEWER = "https://shc2-poc.joshuamandel.com/#";

export const toQrText = (bytes: Uint8Array) => SCHEME + bytesToDigits(bytes);
export function fromQrText(text: string): Uint8Array {
  if (!text.startsWith(SCHEME)) throw new Error(`not a ${SCHEME} code`);
  return digitsToBytes(text.slice(SCHEME.length));
}

/** One QR symbol: the scheme in a byte segment, the payload in a numeric segment. */
export function toQr(bytes: Uint8Array, options: { ecLevel?: "L" | "M" | "Q" | "H"; maxVersion?: number } = {}): QrCode {
  const segments: QrSegment[] = [{ mode: "byte", data: SCHEME }, { mode: "numeric", data: bytesToDigits(bytes) }];
  return encodeQr(segments, { ecLevel: options.ecLevel ?? "L", maxVersion: options.maxVersion ?? 22 });
}

/** One QR symbol whose text is a web link to the default viewer, with the card in the fragment. */
export function toViewerQr(bytes: Uint8Array, options: { ecLevel?: "L" | "M" | "Q" | "H"; maxVersion?: number; viewer?: string } = {}): QrCode {
  const segments: QrSegment[] = [{ mode: "byte", data: (options.viewer ?? VIEWER) + SCHEME }, { mode: "numeric", data: bytesToDigits(bytes) }];
  return encodeQr(segments, { ecLevel: options.ecLevel ?? "L", maxVersion: options.maxVersion ?? 40 });
}

// --- Other carriers, implemented only so their cost can be measured against the same payload ---

/** Health Cards 1.x: base64url, then two digits per character. */
export function shc1Digits(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  const b64u = btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return [...b64u].map((c) => String(c.charCodeAt(0) - 45).padStart(2, "0")).join("");
}

/** RFC 9285 base45 (EU Digital COVID Certificate): two bytes become three alphanumeric-mode characters. */
export function base45(bytes: Uint8Array): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      const v = bytes[i]! * 256 + bytes[i + 1]!;
      out += alphabet[v % 45]! + alphabet[Math.floor(v / 45) % 45]! + alphabet[Math.floor(v / 2025)]!;
    } else out += alphabet[bytes[i]! % 45]! + alphabet[Math.floor(bytes[i]! / 45)]!;
  }
  return out;
}

/** The whole payload as one decimal integer: the limit of what numeric mode can carry. */
export function bigintDigits(bytes: Uint8Array): string {
  let value = 1n; // leading 1 keeps leading zero bytes
  for (const b of bytes) value = (value << 8n) | BigInt(b);
  return value.toString();
}
