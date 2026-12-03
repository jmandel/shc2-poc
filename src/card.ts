// A dense card is a codec reference, that codec's input, and a 2-byte check.
//
//   codec reference   a LEB128 unsigned integer: the codec's id in the registry.
//                     Ids 1..127 take one byte, ids up to 16,383 take two, and so on.
//                     The value 0 means "not registered": the 32-byte SHA-256 of the module follows.
//   codec input       every byte between the reference and the check, passed to the codec untouched.
//   check             the first 2 bytes of the SHA-256 of everything before it. A card that was cut
//                     short or altered is refused before any codec runs (1 in 65,536 slips through).

import { sha256Sync } from "./sha256.ts";

/** Bytes a card adds around the codec input, for a codec named by a registry id below 128. */
export const CHECK_BYTES = 2;

export type CodecRef = { id: number } | { sha256: Uint8Array };
export interface Card { codec: CodecRef; input: Uint8Array }

function leb128(value: number): number[] {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("codec id must be a non-negative integer");
  const out: number[] = [];
  do { const low = value % 128; value = Math.floor(value / 128); out.push(value ? low | 0x80 : low); } while (value);
  return out;
}

export function pack(card: Card): Uint8Array {
  let head: number[];
  if ("id" in card.codec) {
    if (card.codec.id < 1) throw new Error("registered codec ids start at 1");
    head = leb128(card.codec.id);
  } else {
    if (card.codec.sha256.length !== 32) throw new Error("a codec hash is 32 bytes");
    head = [0, ...card.codec.sha256];
  }
  const out = new Uint8Array(head.length + card.input.length + CHECK_BYTES);
  out.set(head);
  out.set(card.input, head.length);
  out.set(sha256Sync(out.subarray(0, out.length - CHECK_BYTES)).subarray(0, CHECK_BYTES), out.length - CHECK_BYTES);
  return out;
}

export function parse(card: Uint8Array): Card {
  if (card.length < 1 + CHECK_BYTES) throw new Error("card is too short");
  const bytes = card.subarray(0, card.length - CHECK_BYTES);
  const want = sha256Sync(bytes);
  for (let i = 0; i < CHECK_BYTES; i++) {
    if (card[bytes.length + i] !== want[i]) throw new Error("card check failed: the card was cut short or altered");
  }
  let id = 0, at = 0;
  for (let scale = 1; ; scale *= 128) {
    const b = bytes[at++];
    if (b === undefined) throw new Error("truncated codec reference");
    id += (b & 0x7f) * scale;
    if (!(b & 0x80)) {
      // One spelling per id: no padded forms such as 0x81 0x00.
      if (at > 1 && b === 0) throw new Error("codec id is not in its shortest form");
      break;
    }
    if (at >= 8) throw new Error("codec id is too large");
  }
  if (id !== 0) return { codec: { id }, input: bytes.subarray(at) };
  if (bytes.length < at + 32) throw new Error("truncated codec hash");
  return { codec: { sha256: bytes.subarray(at, at + 32) }, input: bytes.subarray(at + 32) };
}
