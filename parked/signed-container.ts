// What goes inside the QR, before it is turned into digits. Three modes share one layout:
//
//   byte 0      0x10 unsigned | 0x11 signed | 0x12 anchored
//   codec       one byte: a registry id (1..255), or 0 followed by the 32-byte SHA-256 of the module
//   -- unsigned: the rest is the codec input
//   -- signed:   alg (1 byte), kid (32 bytes), frame, signature (fixed length for the alg)
//   -- anchored: frame, salt (16 bytes)
//   frame       issuer length (1 byte), issuer URL without "https://", nbf (4 bytes, seconds), codec input
//
// Signed mode is a second serialization of an ordinary Health Card JWS, not a new signature format:
// the JWS header is rebuilt from alg, kid and the codec's hash in a fixed spelling, the JWS payload is
// the frame, and the signature is carried raw. The same card can be written out as a compact JWS
// string and verified by the same algorithm rules; its `zip` names the codec in place of DEFLATE.
//
// Anchored mode carries no signature. The issuer publishes the SHA-256 of each card it issues, in
// files signed with a post-quantum algorithm; see anchor.ts.

const utf8 = new TextEncoder();
const text = new TextDecoder("utf-8", { fatal: true });
export const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const b64uDecode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

export type Mode = "unsigned" | "signed" | "anchored";
const MODE_BYTE: Record<Mode, number> = { unsigned: 0x10, signed: 0x11, anchored: 0x12 };
/** Signature algorithms and their fixed signature sizes. Only ES256 fits a QR code today. */
export const ALG_IDS: Record<number, { alg: string; signatureBytes: number }> = {
  1: { alg: "ES256", signatureBytes: 64 },
  2: { alg: "ML-DSA-44", signatureBytes: 2420 },
};

/** A codec is named in the QR by registry id (one byte) or by hash; what is signed is always the hash. */
export interface CodecRef { id?: number; sha256: string }
export interface Frame { iss: string; nbf: number; input: Uint8Array }

function codecBytes(codec: CodecRef): Uint8Array {
  return codec.id ? Uint8Array.of(codec.id) : concat(Uint8Array.of(0), b64uDecode(codec.sha256));
}

export function frameBytes(frame: Frame): Uint8Array {
  if (!frame.iss.startsWith("https://")) throw new Error("iss must be an https URL");
  const iss = utf8.encode(frame.iss.slice(8));
  if (iss.length > 255) throw new Error("iss is too long");
  const nbf = new Uint8Array(4);
  new DataView(nbf.buffer).setUint32(0, frame.nbf);
  return concat(Uint8Array.of(iss.length), iss, nbf, frame.input);
}

export function parseFrame(bytes: Uint8Array): Frame {
  const issLength = bytes[0];
  if (issLength === undefined || bytes.length < 5 + issLength) throw new Error("truncated frame");
  const iss = "https://" + text.decode(bytes.subarray(1, 1 + issLength));
  const nbf = new DataView(bytes.buffer, bytes.byteOffset + 1 + issLength, 4).getUint32(0);
  return { iss, nbf, input: bytes.subarray(5 + issLength) };
}

/** The JWS protected header this serialization stands for, in its one permitted spelling. */
export const jwsHeader = (alg: string, kid: string, codecSha256: string) =>
  `{"alg":"${alg}","kid":"${kid}","typ":"shc+jwt","zip":"wasm-sha256:${codecSha256}"}`;
export const jwsSigningInput = (alg: string, kid: string, codecSha256: string, frame: Uint8Array) =>
  utf8.encode(`${b64u(utf8.encode(jwsHeader(alg, kid, codecSha256)))}.${b64u(frame)}`);

export const packUnsigned = (codec: CodecRef, input: Uint8Array) => concat(Uint8Array.of(MODE_BYTE.unsigned), codecBytes(codec), input);

export function packSigned(codec: CodecRef, algId: number, kid: string, frame: Uint8Array, signature: Uint8Array): Uint8Array {
  if (signature.length !== ALG_IDS[algId]?.signatureBytes) throw new Error("signature has the wrong length for the algorithm");
  const kidBytes = b64uDecode(kid);
  if (kidBytes.length !== 32) throw new Error("kid must be a SHA-256 thumbprint");
  return concat(Uint8Array.of(MODE_BYTE.signed), codecBytes(codec), Uint8Array.of(algId), kidBytes, frame, signature);
}

export const packAnchored = (codec: CodecRef, frame: Uint8Array, salt: Uint8Array) => {
  if (salt.length !== 16) throw new Error("salt must be 16 bytes");
  return concat(Uint8Array.of(MODE_BYTE.anchored), codecBytes(codec), frame, salt);
};

export type Parsed =
  | { mode: "unsigned"; codec: { id?: number; sha256?: string }; input: Uint8Array }
  | { mode: "signed"; codec: { id?: number; sha256?: string }; alg: string; kid: string; frameBytes: Uint8Array; frame: Frame; signature: Uint8Array }
  | { mode: "anchored"; codec: { id?: number; sha256?: string }; frameBytes: Uint8Array; frame: Frame; salt: Uint8Array };

export function parse(bytes: Uint8Array): Parsed {
  const need = (n: number) => { if (bytes.length < n) throw new Error("truncated"); };
  need(2);
  let at = 2;
  let codec: { id?: number; sha256?: string };
  if (bytes[1] === 0) { need(34); codec = { sha256: b64u(bytes.subarray(2, 34)) }; at = 34; } else codec = { id: bytes[1] };
  switch (bytes[0]) {
    case MODE_BYTE.unsigned: return { mode: "unsigned", codec, input: bytes.subarray(at) };
    case MODE_BYTE.signed: {
      need(at + 33);
      const info = ALG_IDS[bytes[at]!];
      if (!info) throw new Error("unknown signature algorithm");
      const kid = b64u(bytes.subarray(at + 1, at + 33));
      need(at + 33 + 5 + info.signatureBytes);
      const frame = bytes.subarray(at + 33, bytes.length - info.signatureBytes);
      return { mode: "signed", codec, alg: info.alg, kid, frameBytes: frame, frame: parseFrame(frame), signature: bytes.subarray(bytes.length - info.signatureBytes) };
    }
    case MODE_BYTE.anchored: {
      need(at + 5 + 16);
      const frame = bytes.subarray(at, bytes.length - 16);
      return { mode: "anchored", codec, frameBytes: frame, frame: parseFrame(frame), salt: bytes.subarray(bytes.length - 16) };
    }
    default: throw new Error("unknown container version or mode");
  }
}
