/**
 * Browser-safe wire encoder for Codec #1 (`0x01`, `fhir-generic`).
 * Zero Node-only imports — works in any modern browser or Bun/Node runtime.
 */

import { prepareBundle, type PrepareStats } from "./prepare.ts";
import type { EncodeOptions, EncodeResult, FhirBundle, FhirGenericInput, ShlPayload } from "./model.d.ts";

export const FLAG_HAS_BUNDLE = 0x01;
export const FLAG_HAS_SHLINK = 0x02;
export const FLAG_RAW_UNCOMPRESSED = 0x04;

const MAX_SHL_URL_LEN = 512;
const MAX_SHL_FLAG_LEN = 16;
const MAX_SHL_LABEL_LEN = 128;

const encoder = new TextEncoder();

class BitWriter {
  private bytes: number[] = [];
  private cur = 0;
  private bitPos = 0;

  writeBit(bit: boolean): void {
    if (bit) {
      this.cur |= 1 << (7 - this.bitPos);
    }
    this.bitPos++;
    if (this.bitPos === 8) {
      this.bytes.push(this.cur);
      this.cur = 0;
      this.bitPos = 0;
    }
  }

  writeBits(val: number, nbits: number): void {
    for (let i = nbits - 1; i >= 0; i--) {
      this.writeBit(((val >>> i) & 1) !== 0);
    }
  }

  writeUleb(v: number): void {
    if (!Number.isInteger(v) || v < 0) {
      throw new Error(`ULEB128 requires a non-negative integer, got ${v}`);
    }
    let rem = BigInt(v);
    while (true) {
      let b = Number(rem & 0x7fn);
      rem >>= 7n;
      if (rem !== 0n) b |= 0x80;
      this.writeBits(b, 8);
      if (rem === 0n) break;
    }
  }

  writeSmallLen(len: number): void {
    if (len < 31) {
      this.writeBits(len, 5);
    } else {
      this.writeBits(31, 5);
      this.writeUleb(len - 31);
    }
  }

  writeRawBytes(xs: Uint8Array): void {
    for (let i = 0; i < xs.length; i++) {
      this.writeBits(xs[i]!, 8);
    }
  }

  writeBytes(xs: Uint8Array): void {
    this.writeSmallLen(xs.length);
    this.writeRawBytes(xs);
  }

  finish(): Uint8Array {
    if (this.bitPos !== 0) {
      this.bytes.push(this.cur);
      this.cur = 0;
      this.bitPos = 0;
    }
    return new Uint8Array(this.bytes);
  }
}

function b64urlVal(ch: number): number {
  if (ch >= 0x41 && ch <= 0x5a) return ch - 0x41; // A-Z
  if (ch >= 0x61 && ch <= 0x7a) return ch - 0x61 + 26; // a-z
  if (ch >= 0x30 && ch <= 0x39) return ch - 0x30 + 52; // 0-9
  if (ch === 0x2d) return 62; // -
  if (ch === 0x5f) return 63; // _
  return -1;
}

/** Strictly decode a 43-character unpadded base64url key into 32 raw bytes. */
export function decodeShlKey32(key: string): Uint8Array {
  if (typeof key !== "string" || key.length !== 43) {
    throw new Error("shlink.key must be 43 unpadded base64url characters (32 bytes)");
  }
  const out = new Uint8Array(32);
  let oi = 0;
  for (let i = 0; i < 40; i += 4) {
    const a = b64urlVal(key.charCodeAt(i));
    const b = b64urlVal(key.charCodeAt(i + 1));
    const c = b64urlVal(key.charCodeAt(i + 2));
    const d = b64urlVal(key.charCodeAt(i + 3));
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new Error("invalid base64url character in shlink.key");
    }
    const v = (a << 18) | (b << 12) | (c << 6) | d;
    out[oi++] = (v >>> 16) & 0xff;
    out[oi++] = (v >>> 8) & 0xff;
    out[oi++] = v & 0xff;
  }
  const a = b64urlVal(key.charCodeAt(40));
  const b = b64urlVal(key.charCodeAt(41));
  const c = b64urlVal(key.charCodeAt(42));
  if (a < 0 || b < 0 || c < 0) {
    throw new Error("invalid base64url character in shlink.key");
  }
  if ((c & 0x03) !== 0) {
    throw new Error("non-canonical trailing bits in shlink.key");
  }
  const v = (a << 12) | (b << 6) | c;
  out[30] = (v >>> 10) & 0xff;
  out[31] = (v >>> 2) & 0xff;
  return out;
}

/**
 * Bit-pack a `1A` SMART Health Link payload matching `shc2_codec_kit::shlink::encode_shlink`
 * bit-for-bit, zero-padded to the next byte boundary.
 */
export function encodeShlinkBits(shlink: ShlPayload): Uint8Array {
  if (!shlink || typeof shlink !== "object") {
    throw new Error("shlink must be an object");
  }
  if (typeof shlink.url !== "string" || shlink.url.length === 0) {
    throw new Error("shlink.url must be a non-empty string");
  }
  const urlBytes = encoder.encode(shlink.url);
  if (urlBytes.length > MAX_SHL_URL_LEN) {
    throw new Error(`shlink.url exceeds ${MAX_SHL_URL_LEN} UTF-8 bytes`);
  }
  const key32 = decodeShlKey32(shlink.key);

  const w = new BitWriter();
  if (shlink.url.startsWith("https://")) {
    const rest = encoder.encode(shlink.url.slice(8));
    if (rest.length === 0) throw new Error("empty https:// shlink.url");
    w.writeBit(true);
    w.writeBytes(rest);
  } else {
    w.writeBit(false);
    w.writeBytes(urlBytes);
  }
  w.writeRawBytes(key32);

  const hasExp = shlink.exp !== undefined && shlink.exp !== null;
  const hasFlag = shlink.flag !== undefined && shlink.flag !== null;
  const hasLabel = shlink.label !== undefined && shlink.label !== null;

  w.writeBit(hasExp);
  w.writeBit(hasFlag);
  w.writeBit(hasLabel);

  if (hasExp) {
    w.writeUleb(shlink.exp!);
  }
  if (hasFlag) {
    const fl = shlink.flag!;
    if (typeof fl !== "string" || fl.length === 0) {
      throw new Error("shlink.flag must be a non-empty string");
    }
    if (fl === "L") w.writeBits(0, 2);
    else if (fl === "P") w.writeBits(1, 2);
    else if (fl === "LP") w.writeBits(2, 2);
    else {
      const flBytes = encoder.encode(fl);
      if (flBytes.length > MAX_SHL_FLAG_LEN) {
        throw new Error(`shlink.flag exceeds ${MAX_SHL_FLAG_LEN} UTF-8 bytes`);
      }
      w.writeBits(3, 2);
      w.writeBytes(flBytes);
    }
  }
  if (hasLabel) {
    const lb = shlink.label!;
    if (typeof lb !== "string" || lb.length === 0) {
      throw new Error("shlink.label must be a non-empty string");
    }
    const lbBytes = encoder.encode(lb);
    if (lbBytes.length > MAX_SHL_LABEL_LEN) {
      throw new Error(`shlink.label exceeds ${MAX_SHL_LABEL_LEN} UTF-8 bytes`);
    }
    w.writeBytes(lbBytes);
  }

  return w.finish();
}

export function normalizeGenericInput(input: FhirGenericInput): { bundle?: FhirBundle; shlink?: ShlPayload } {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("fhir-generic input must be a FHIR Bundle or { bundle?, shlink? } object");
  }
  const obj = input as Record<string, unknown>;
  if (obj.resourceType === "Bundle") {
    return { bundle: input as FhirBundle };
  }
  const bundle = obj.bundle as FhirBundle | undefined;
  const shlink = obj.shlink as ShlPayload | undefined;
  if (!bundle && !shlink) {
    throw new Error("fhir-generic input must contain bundle and/or shlink");
  }
  if (bundle !== undefined) {
    if (!bundle || typeof bundle !== "object" || bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
      throw new Error("bundle must be a FHIR Bundle object with an entry array");
    }
  }
  return { bundle, shlink };
}

/**
 * Pure browser-compatible encoder supporting `compress: "none"` (raw UTF-8 JSON)
 * or a caller-provided `zstdCompress` + `dictionary`.
 */
export function encodeGenericWire(
  input: FhirGenericInput,
  opts?: EncodeOptions,
): EncodeResult {
  const { bundle, shlink } = normalizeGenericInput(input);
  const compress = opts?.compress ?? "none";

  let flags = 0;
  let shlinkBytes = new Uint8Array(0);
  if (shlink) {
    flags |= FLAG_HAS_SHLINK;
    shlinkBytes = encodeShlinkBits(shlink);
  }

  let prepareStats: PrepareStats = { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 };
  let bundleJsonBytes = 0;
  let bundleWire = new Uint8Array(0);

  if (bundle) {
    flags |= FLAG_HAS_BUNDLE;
    const prepared = prepareBundle(bundle, { preserveIds: opts?.preserveIds });
    prepareStats = prepared.stats;
    const minified = encoder.encode(JSON.stringify(prepared.bundle));
    bundleJsonBytes = minified.length;

    if (compress === "none") {
      flags |= FLAG_RAW_UNCOMPRESSED;
      bundleWire = minified;
    } else if (compress === "zstd") {
      if (!opts?.zstdCompress || !opts?.dictionary) {
        throw new Error(
          'compress: "zstd" in browser wire encoder requires { zstdCompress, dictionary }; use encode.ts in Bun/Node or pass compress: "none"',
        );
      }
      bundleWire = opts.zstdCompress(minified, opts.dictionary);
    } else {
      throw new Error(`Unsupported compress mode: ${String(compress)}`);
    }
  }

  const payload = new Uint8Array(1 + shlinkBytes.length + bundleWire.length);
  payload[0] = flags;
  payload.set(shlinkBytes, 1);
  payload.set(bundleWire, 1 + shlinkBytes.length);

  return {
    payload,
    flags,
    prepareStats,
    bundleJsonBytes,
    bundleWireBytes: bundleWire.length,
    shlinkWireBytes: shlinkBytes.length,
  };
}
