// Client-side FIPS 204 ML-DSA-65 demo signer (`verify/ml-dsa-65-demo-signer.wasm`).
// Browser and Bun compatible (zero Node-only imports).
//
// Enables client-side signed-card and hash-list bucket signing in browsers
// (Chrome, Safari, Firefox) that do not yet expose native WebCrypto ML-DSA-65,
// without requiring a signing server.

import {
  AUTH_ALG,
  buildInlineSigInput,
  encodeBindBytes,
  packAuthInline,
  packInnerBody,
  type Card,
  type KeyRef,
} from "../src/card.ts";
import { HASH_BUCKET_JWS_TYP, type HashBucketPayload } from "../src/auth.ts";
import { hex, sha256 } from "../src/host.ts";
import { b64uDecode, b64uEncode } from "../src/shl.ts";
import { auditWasm } from "../src/wasm-audit.ts";
import { ML_DSA_65_SIG_BYTES, VERIFIER_MAX_MEMORY_PAGES } from "./verifier.ts";

/** FIPS 204 ML-DSA-65 keygen seed (`xi`) length in bytes. */
export const ML_DSA_65_SEED_BYTES = 32;
/** FIPS 204 ML-DSA-65 expanded secret key (`sk`) length in bytes. */
export const ML_DSA_65_SK_BYTES = 4032;
/** FIPS 204 ML-DSA-65 signing randomness (`rnd`) length in bytes. */
export const ML_DSA_65_RND_BYTES = 32;

export { ML_DSA_65_SIG_BYTES };

/** Pinned SHA-256 (lowercase hex) of `verify/ml-dsa-65-demo-signer.wasm`. */
export const ML_DSA_65_DEMO_SIGNER_WASM_SHA256 =
  "2461fdfa7466422255c6dfa101c26dd0c608ee4e6ed80f79cb22e23e5c935bee";

export interface DemoSignerModuleOptions {
  /** Override the pinned SHA-256 hex digest (defaults to ML_DSA_65_DEMO_SIGNER_WASM_SHA256). */
  expectedSha256?: string;
  /** Skip SHA-256 pin verification (not recommended outside tests). */
  skipPinCheck?: boolean;
  /** Skip static WASM audit (default: false). */
  skipAudit?: boolean;
}

export interface AkpPrivateJwk {
  kty: "AKP";
  alg: string;
  priv: string;
  pub?: string;
  kid?: string;
  key_ops?: string[];
  ext?: boolean;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false });
const compiledCache = new Map<string, WebAssembly.Module>();

/**
 * Extracts raw private key bytes (32-byte FIPS 204 seed `xi` or 4,032-byte expanded `sk`)
 * from either a `Uint8Array` or an RFC 9964 `kty: "AKP"` private JWK.
 */
export function decodeMlDsa65PrivateKey(privateKey: Uint8Array | AkpPrivateJwk): Uint8Array {
  let bytes: Uint8Array;
  if (privateKey instanceof Uint8Array) {
    bytes = privateKey;
  } else {
    if (
      !privateKey ||
      privateKey.kty !== "AKP" ||
      privateKey.alg !== "ML-DSA-65" ||
      typeof privateKey.priv !== "string"
    ) {
      throw new Error("expected ML-DSA-65 AKP private JWK with string priv field");
    }
    bytes = b64uDecode(privateKey.priv);
  }
  if (bytes.length !== ML_DSA_65_SEED_BYTES && bytes.length !== ML_DSA_65_SK_BYTES) {
    throw new Error(
      `ML-DSA-65 private key must be ${ML_DSA_65_SEED_BYTES} bytes (seed) or ${ML_DSA_65_SK_BYTES} bytes (sk), got ${bytes.length}`,
    );
  }
  return bytes;
}

async function compileDemoSignerModule(
  wasmBytes: Uint8Array,
  opts?: DemoSignerModuleOptions,
): Promise<WebAssembly.Module> {
  const digest = hex(await sha256(wasmBytes));
  const expected = opts?.expectedSha256 ?? ML_DSA_65_DEMO_SIGNER_WASM_SHA256;
  if (!opts?.skipPinCheck && digest !== expected) {
    throw new Error(
      `ML-DSA-65 demo signer WASM SHA-256 mismatch: expected ${expected}, got ${digest}`,
    );
  }

  let module = compiledCache.get(digest);
  if (module) return module;

  if (!opts?.skipAudit) {
    const audit = auditWasm(wasmBytes, {
      mode: "signer",
      maxMemoryPages: VERIFIER_MAX_MEMORY_PAGES,
    });
    if (audit.violations.length > 0) {
      throw new Error(`ML-DSA-65 demo signer WASM failed audit: ${audit.violations[0]}`);
    }
    if (audit.sections.includes(2)) {
      throw new Error("ML-DSA-65 demo signer WASM must not contain an import section");
    }
    if (audit.sections.includes(8)) {
      throw new Error("ML-DSA-65 demo signer WASM must not contain a start section");
    }
  }

  module = await WebAssembly.compile(wasmBytes);
  if (WebAssembly.Module.imports(module).length > 0) {
    throw new Error("ML-DSA-65 demo signer WASM must declare zero imports");
  }
  compiledCache.set(digest, module);
  return module;
}

/**
 * Signs `message` using FIPS 204 ML-DSA-65 via `verify/ml-dsa-65-demo-signer.wasm`.
 *
 * Accepts either a 32-byte FIPS 204 keygen seed (`xi`, as stored in RFC 9964 AKP JWK `priv`)
 * or a 4,032-byte expanded ML-DSA-65 secret key (`sk`).
 * Generates 32 random bytes via `crypto.getRandomValues` if `rnd32` is omitted.
 * Returns the raw 3,309-byte FIPS 204 ML-DSA-65 signature.
 */
export async function signMlDsa65Wasm(
  wasmBytes: Uint8Array,
  privKeyBytes: Uint8Array,
  message: Uint8Array,
  rnd32?: Uint8Array,
  opts?: DemoSignerModuleOptions,
): Promise<Uint8Array> {
  if (
    privKeyBytes.length !== ML_DSA_65_SEED_BYTES &&
    privKeyBytes.length !== ML_DSA_65_SK_BYTES
  ) {
    throw new Error(
      `ML-DSA-65 private key must be ${ML_DSA_65_SEED_BYTES} or ${ML_DSA_65_SK_BYTES} bytes, got ${privKeyBytes.length}`,
    );
  }

  const rnd = rnd32 ?? crypto.getRandomValues(new Uint8Array(ML_DSA_65_RND_BYTES));
  if (rnd.length !== ML_DSA_65_RND_BYTES) {
    throw new Error(`ML-DSA-65 rnd32 must be ${ML_DSA_65_RND_BYTES} bytes, got ${rnd.length}`);
  }

  const module = await compileDemoSignerModule(wasmBytes, opts);
  // Fresh instance per sign call: zero state shared or retained across calls.
  const { exports } = await WebAssembly.instantiate(module, {});
  const memory = exports.memory as WebAssembly.Memory;
  const alloc = exports.shc_alloc as (len: number) => number;
  const signSeed = exports.shc_sign_seed as (
    keyPtr: number,
    keyLen: number,
    msgPtr: number,
    msgLen: number,
    rndPtr: number,
    rndLen: number,
  ) => number;

  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof alloc !== "function" ||
    typeof signSeed !== "function"
  ) {
    throw new Error(
      "ML-DSA-65 demo signer WASM missing required exports (memory, shc_alloc, shc_sign_seed)",
    );
  }

  const writeBuf = (data: Uint8Array): number => {
    if (data.length === 0) return 0;
    const ptr = alloc(data.length) >>> 0;
    if (ptr === 0) throw new Error("ML-DSA-65 demo signer WASM allocation failed");
    if (ptr + data.length > memory.buffer.byteLength) {
      throw new Error("ML-DSA-65 demo signer WASM returned out-of-bounds allocation");
    }
    new Uint8Array(memory.buffer, ptr, data.length).set(data);
    return ptr;
  };

  const keyPtr = writeBuf(privKeyBytes);
  const msgPtr = writeBuf(message);
  const rndPtr = writeBuf(rnd);

  const recPtr = signSeed(
    keyPtr,
    privKeyBytes.length,
    msgPtr,
    message.length,
    rndPtr,
    rnd.length,
  ) >>> 0;

  if (recPtr === 0 || recPtr + 12 > memory.buffer.byteLength) {
    throw new Error("ML-DSA-65 demo signer WASM returned invalid result record pointer");
  }

  const view = new DataView(memory.buffer, recPtr, 12);
  const status = view.getInt32(0, true);
  const outPtr = view.getUint32(4, true);
  const outLen = view.getUint32(8, true);

  if (outPtr + outLen > memory.buffer.byteLength) {
    throw new Error("ML-DSA-65 demo signer WASM returned out-of-bounds output slice");
  }

  const outBytes = new Uint8Array(memory.buffer, outPtr, outLen);
  if (status !== 0) {
    const errText = outLen > 0 ? dec.decode(outBytes) : `status ${status}`;
    throw new Error(`ML-DSA-65 demo signer failed (status ${status}): ${errText}`);
  }
  if (outLen !== ML_DSA_65_SIG_BYTES) {
    throw new Error(
      `ML-DSA-65 demo signer returned unexpected signature length ${outLen} (expected ${ML_DSA_65_SIG_BYTES})`,
    );
  }

  return outBytes.slice();
}

export interface SignCardInlineBrowserOptions {
  /** Card struct or pre-packed inner body bytes (`codec_ref || codec_input`). */
  card: Card | Uint8Array;
  /** Raw 32-byte FIPS 204 seed, 4,032-byte expanded `sk`, or RFC 9964 AKP private JWK. */
  privateKey: Uint8Array | AkpPrivateJwk;
  /** Signed-card key reference (`iss-kid` or `key-hint`). */
  keyRef: KeyRef;
  /** Bytes of `verify/ml-dsa-65-demo-signer.wasm`. */
  wasmBytes: Uint8Array;
  /** Algorithm ID (defaults to `AUTH_ALG.ML_DSA_65 = 1`). */
  algId?: number;
  /** Optional 32-byte SHA-256 binding to another card's inner body (`bind_kind = 0x01`). */
  bindsSha256?: Uint8Array;
  /** Convenience alternative to `bindsSha256`: hashes the bound card's inner body with SHA-256. */
  previewInnerBody?: Uint8Array;
  /** Optional 32-byte deterministic signing randomness (defaults to random). */
  rnd32?: Uint8Array;
}

/**
 * Signs an inner card body with FIPS 204 ML-DSA-65 in the browser (via WASM demo signer)
 * and wraps it in a signed-card authentication wrapper (`0x80 0x00 0x02 ...`, standalone or bound).
 */
export async function signCardInlineBrowser(
  opts: SignCardInlineBrowserOptions,
): Promise<Uint8Array> {
  const algId = opts.algId ?? AUTH_ALG.ML_DSA_65;
  if (algId !== AUTH_ALG.ML_DSA_65) {
    throw new Error(
      `signCardInlineBrowser currently supports AUTH_ALG.ML_DSA_65 (${AUTH_ALG.ML_DSA_65}), got ${algId}`,
    );
  }
  let bindsSha256 = opts.bindsSha256;
  if (opts.previewInnerBody !== undefined) {
    const computed = await sha256(opts.previewInnerBody);
    if (bindsSha256 !== undefined) {
      let same = bindsSha256.length === computed.length;
      for (let i = 0; same && i < computed.length; i++) {
        if (bindsSha256[i] !== computed[i]) same = false;
      }
      if (!same) {
        throw new Error("bindsSha256 does not match sha256(previewInnerBody)");
      }
    }
    bindsSha256 = computed;
  }
  // Validate bind bytes upfront using the shared card.ts helper.
  encodeBindBytes(bindsSha256);

  const rawBody = opts.card instanceof Uint8Array ? opts.card : packInnerBody(opts.card);
  const sigInput = buildInlineSigInput(algId, opts.keyRef, rawBody, bindsSha256);
  const privKeyBytes = decodeMlDsa65PrivateKey(opts.privateKey);
  const sig = await signMlDsa65Wasm(opts.wasmBytes, privKeyBytes, sigInput, opts.rnd32);
  return packAuthInline({ algId, keyRef: opts.keyRef, bindsSha256, sig, inner: rawBody });
}

export interface SignHashBucketBrowserOptions {
  /** Hash bucket payload (`{ iss, prefix, iat, exp?, hashes, revoked? }`). */
  bucket: HashBucketPayload;
  /** Raw 32-byte FIPS 204 seed, 4,032-byte expanded `sk`, or RFC 9964 AKP private JWK. */
  privateKey: Uint8Array | AkpPrivateJwk;
  /** Issuer key ID matching the public JWK in `/.well-known/jwks.json`. */
  kid: string;
  /** Bytes of `verify/ml-dsa-65-demo-signer.wasm`. */
  wasmBytes: Uint8Array;
  /** Optional 32-byte deterministic signing randomness (defaults to random). */
  rnd32?: Uint8Array;
}

/**
 * Signs a hash-list bucket object with FIPS 204 ML-DSA-65 in the browser (via WASM demo signer)
 * into a compact JWS (`alg: "ML-DSA-65", typ: "shc2-hash-bucket+jwt"`).
 */
export async function signHashBucketBrowser(
  opts: SignHashBucketBrowserOptions,
): Promise<string>;
export async function signHashBucketBrowser(
  bucketObj: HashBucketPayload,
  privateKey: Uint8Array | AkpPrivateJwk,
  kid: string,
  wasmBytes: Uint8Array,
  rnd32?: Uint8Array,
): Promise<string>;
export async function signHashBucketBrowser(
  bucketOrOpts: HashBucketPayload | SignHashBucketBrowserOptions,
  privateKey?: Uint8Array | AkpPrivateJwk,
  kid?: string,
  wasmBytes?: Uint8Array,
  rnd32?: Uint8Array,
): Promise<string> {
  const opts: SignHashBucketBrowserOptions =
    "bucket" in bucketOrOpts && "wasmBytes" in bucketOrOpts
      ? bucketOrOpts
      : {
          bucket: bucketOrOpts as HashBucketPayload,
          privateKey: privateKey!,
          kid: kid!,
          wasmBytes: wasmBytes!,
          rnd32,
        };

  const headerB64u = b64uEncode(
    enc.encode(JSON.stringify({ alg: "ML-DSA-65", typ: HASH_BUCKET_JWS_TYP, kid: opts.kid })),
  );
  const payloadB64u = b64uEncode(enc.encode(JSON.stringify(opts.bucket)));
  const signingInput = enc.encode(`${headerB64u}.${payloadB64u}`);
  const privKeyBytes = decodeMlDsa65PrivateKey(opts.privateKey);
  const sig = await signMlDsa65Wasm(opts.wasmBytes, privKeyBytes, signingInput, opts.rnd32);
  return `${headerB64u}.${payloadB64u}.${b64uEncode(sig)}`;
}
