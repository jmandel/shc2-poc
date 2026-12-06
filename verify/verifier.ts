// Policy-pinned FIPS 204 ML-DSA-65 verifier (VERIFY-ABI v0.1).
//
// Tries native WebCrypto ML-DSA-65 first (e.g., Bun / Node / modern browsers),
// and falls back transparently to the policy-pinned zero-import, zero-float
// #![no_std] Rust WASM verifier (`verify/ml-dsa-65.wasm`), verified against its
// pinned SHA-256 digest before execution.

import { AUTH_ALG, ES384_PK_BYTES, ES384_SIG_BYTES } from "../src/card.ts";
import { hex, sha256 } from "../src/host.ts";
import { auditWasm } from "../src/wasm-audit.ts";

/** FIPS 204 ML-DSA-65 public key length in bytes. */
export const ML_DSA_65_PK_BYTES = 1952;
/** FIPS 204 ML-DSA-65 signature length in bytes. */
export const ML_DSA_65_SIG_BYTES = 3309;

/** Pinned SHA-256 (lowercase hex) of `verify/ml-dsa-65.wasm`. */
export const ML_DSA_65_WASM_SHA256 =
  "66bde220bd708bdaadaa94b00fdd19e9f2dc9a20bf6781359e68af2e7974f826";

/** Maximum linear memory pages allowed for VERIFY-ABI v0.1 WASM verifiers (256 pages = 16 MiB). */
export const VERIFIER_MAX_MEMORY_PAGES = 256;

export interface VerifierDescriptor {
  algId: number;
  name: string;
  postQuantum: boolean;
  pkBytes: number;
  sigBytes: number;
  wasmSha256?: string;
  wasmPath?: string;
}

/** Table-driven verifier metadata registry keyed by signed-card `alg_id`. */
export const VERIFIER_REGISTRY: ReadonlyMap<number, VerifierDescriptor> = new Map<
  number,
  VerifierDescriptor
>([
  [
    AUTH_ALG.ML_DSA_65,
    {
      algId: AUTH_ALG.ML_DSA_65,
      name: "ML-DSA-65",
      postQuantum: true,
      pkBytes: ML_DSA_65_PK_BYTES,
      sigBytes: ML_DSA_65_SIG_BYTES,
      wasmSha256: ML_DSA_65_WASM_SHA256,
      wasmPath: "verify/ml-dsa-65.wasm",
    },
  ],
  [
    AUTH_ALG.ES384,
    {
      algId: AUTH_ALG.ES384,
      name: "ES384",
      postQuantum: false,
      pkBytes: ES384_PK_BYTES,
      sigBytes: ES384_SIG_BYTES,
    },
  ],
]);

/** Looks up verifier metadata by signed-card `alg_id`, or `undefined` if not registered. */
export function getVerifierDescriptor(algId: number): VerifierDescriptor | undefined {
  return VERIFIER_REGISTRY.get(algId);
}

export const VERIFY_STATUS = {
  VALID: 0,
  INVALID: 1,
  MALFORMED: 2,
} as const;

export type VerifyStatus = (typeof VERIFY_STATUS)[keyof typeof VERIFY_STATUS];

export interface VerifyOptions {
  /** Skip native WebCrypto and force execution through the WASM verifier. */
  forceWasm?: boolean;
  /** Override the pinned SHA-256 hex digest (defaults to ML_DSA_65_WASM_SHA256). */
  expectedSha256?: string;
  /** Skip SHA-256 pin verification (not recommended outside tests). */
  skipPinCheck?: boolean;
  /** Skip static WASM audit (default: false). */
  skipAudit?: boolean;
}

const compiledCache = new Map<string, WebAssembly.Module>();

function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function isWebCryptoDataError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { name?: unknown }).name === "DataError");
}

/**
 * Attempts native WebCrypto ML-DSA-65 verification.
 * Returns `true`/`false` if native WebCrypto supports ML-DSA-65 (including `false` on `DataError`
 * for malformed key or signature bytes), or `null` if the runtime does not support ML-DSA-65 natively.
 */
export async function verifyMlDsa65Native(
  publicKeyBytes: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  if (publicKeyBytes.length !== ML_DSA_65_PK_BYTES || signature.length !== ML_DSA_65_SIG_BYTES) {
    return false;
  }
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "raw-public" as KeyFormat,
      publicKeyBytes,
      { name: "ML-DSA-65" },
      false,
      ["verify"],
    );
  } catch (rawErr) {
    if (isWebCryptoDataError(rawErr)) return false;
    try {
      key = await crypto.subtle.importKey(
        "jwk",
        { kty: "AKP", alg: "ML-DSA-65", pub: b64uEncode(publicKeyBytes) } as JsonWebKey,
        { name: "ML-DSA-65" },
        false,
        ["verify"],
      );
    } catch (jwkErr) {
      if (isWebCryptoDataError(jwkErr)) return false;
      return null;
    }
  }
  try {
    return await crypto.subtle.verify({ name: "ML-DSA-65" }, key, signature, message);
  } catch (verifyErr) {
    if (isWebCryptoDataError(verifyErr)) return false;
    return null;
  }
}

/**
 * Runs FIPS 204 ML-DSA-65 verification through `verify/ml-dsa-65.wasm` (VERIFY-ABI v0.1).
 * Verifies the WASM module's SHA-256 against the policy pin and audits it before execution.
 * Returns `0` (VALID), `1` (INVALID), or `2` (MALFORMED).
 */
export async function verifyMlDsa65WasmStatus(
  publicKeyBytes: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
  wasmBytes: Uint8Array,
  opts?: Omit<VerifyOptions, "forceWasm">,
): Promise<VerifyStatus> {
  const digest = hex(await sha256(wasmBytes));
  const expected = opts?.expectedSha256 ?? ML_DSA_65_WASM_SHA256;
  if (!opts?.skipPinCheck && digest !== expected) {
    throw new Error(
      `ML-DSA-65 verifier WASM SHA-256 mismatch: expected ${expected}, got ${digest}`,
    );
  }

  let module = compiledCache.get(digest);
  if (!module) {
    if (!opts?.skipAudit) {
      const audit = auditWasm(wasmBytes, { mode: "verifier", maxMemoryPages: VERIFIER_MAX_MEMORY_PAGES });
      if (audit.violations.length > 0) {
        throw new Error(`ML-DSA-65 verifier WASM failed audit: ${audit.violations[0]}`);
      }
    }
    module = await WebAssembly.compile(wasmBytes);
    if (WebAssembly.Module.imports(module).length > 0) {
      throw new Error("ML-DSA-65 verifier WASM must declare zero imports");
    }
    compiledCache.set(digest, module);
  }

  // Fresh instance per verification call: zero state shared between verifications.
  const { exports } = await WebAssembly.instantiate(module, {});
  const memory = exports.memory as WebAssembly.Memory;
  const alloc = exports.shc_alloc as (len: number) => number;
  const verify = exports.shc_verify as (
    pkPtr: number,
    pkLen: number,
    msgPtr: number,
    msgLen: number,
    sigPtr: number,
    sigLen: number,
  ) => number;

  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof alloc !== "function" ||
    typeof verify !== "function"
  ) {
    throw new Error("ML-DSA-65 verifier WASM missing required exports (memory, shc_alloc, shc_verify)");
  }

  const writeBuf = (data: Uint8Array): number => {
    const ptr = alloc(data.length) >>> 0;
    if (ptr === 0) throw new Error("ML-DSA-65 verifier WASM allocation failed");
    if (ptr + data.length > memory.buffer.byteLength) {
      throw new Error("ML-DSA-65 verifier WASM returned out-of-bounds allocation");
    }
    new Uint8Array(memory.buffer, ptr, data.length).set(data);
    return ptr;
  };

  const pkPtr = writeBuf(publicKeyBytes);
  const msgPtr = writeBuf(message);
  const sigPtr = writeBuf(signature);

  const status = verify(
    pkPtr,
    publicKeyBytes.length,
    msgPtr,
    message.length,
    sigPtr,
    signature.length,
  );
  if (status === 0 || status === 1 || status === 2) return status;
  return VERIFY_STATUS.MALFORMED;
}

/** Runs ML-DSA-65 verification through the pinned WASM verifier and returns a boolean. */
export async function verifyMlDsa65Wasm(
  publicKeyBytes: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
  wasmBytes: Uint8Array,
  opts?: Omit<VerifyOptions, "forceWasm">,
): Promise<boolean> {
  const status = await verifyMlDsa65WasmStatus(publicKeyBytes, message, signature, wasmBytes, opts);
  return status === VERIFY_STATUS.VALID;
}

/**
 * Policy-pinned ML-DSA-65 verification.
 * Tries native WebCrypto ML-DSA-65 first and falls back transparently to `verify/ml-dsa-65.wasm`.
 */
export async function verifyMlDsa65(
  publicKeyBytes: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
  wasmBytes?: Uint8Array,
  opts?: VerifyOptions,
): Promise<boolean> {
  if (!opts?.forceWasm) {
    const native = await verifyMlDsa65Native(publicKeyBytes, message, signature);
    if (native !== null) return native;
  }
  if (!wasmBytes) {
    throw new Error(
      "Native WebCrypto ML-DSA-65 is unavailable (or forceWasm is set) and no verify/ml-dsa-65.wasm bytes were provided",
    );
  }
  return verifyMlDsa65Wasm(publicKeyBytes, message, signature, wasmBytes, opts);
}
