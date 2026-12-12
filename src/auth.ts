// Composable Authentication for Dense QR Cards (signed cards, hash-listed cards,
// and bound linked records). Browser and Bun compatible (zero Node-only imports).
//
// - Signed card: inline binary signature (`ML-DSA-65` post-quantum default, or `ES384`
//                ECDSA P-384 / SHA-384 classical transitional inline-QR option), standalone
//                or bound to another card's body (`bind_kind`), verified BEFORE codec decode —
//                used directly or hosted as `application/shc2` via an embedded SMART Health Link.
// - Hash-listed card: ML-DSA-65-signed static hash buckets (`/.well-known/shc2-hashes/<4-hex>.json`).

import {
  AUTH_ALG,
  authAlgName,
  buildHashDigestInput,
  buildInlineSigInput,
  ES384_PK_BYTES,
  ES384_SIG_BYTES,
  isPostQuantumAlg,
  packAuthInline,
  packInnerBody,
  parseEnvelope,
  validateWireIss,
  type Card,
  type KeyRef,
  type ParsedEnvelope,
} from "./card.ts";
import { asBufferSource, b64uDecode, b64uEncode, hex, type FetchLike } from "./encoding.ts";
import { sha256 } from "./host.ts";
import { ML_DSA_65_PK_BYTES, verifyMlDsa65 } from "../verify/verifier.ts";

/** Exact JWS `typ` header value required on signed hash-list buckets. */
export const HASH_BUCKET_JWS_TYP = "shc2-hash-bucket+jwt";

/** Default bucket filename prefix length in hex characters (4 hex chars = 65,536 buckets). */
export const DEFAULT_HASH_BUCKET_PREFIX_LEN = 4;

/** Structured verification status codes aligned with reader trust treatment (D2). */
export type AuthVerifyStatus =
  | "ok"
  | "revoked"
  | "not-listed"
  | "bad-list-sig"
  | "unreachable"
  | "bad-sig"
  | "key-not-found"
  | "unsupported-alg"
  | "unbound";

export type InlineVerifyStatus = Extract<
  AuthVerifyStatus,
  "ok" | "bad-sig" | "key-not-found" | "unsupported-alg" | "unbound" | "unreachable"
>;

export type HashBucketVerifyStatus = Extract<
  AuthVerifyStatus,
  "ok" | "revoked" | "not-listed" | "bad-list-sig" | "unreachable" | "unsupported-alg"
>;

/** Default reader policy for signed hash-list buckets: post-quantum `ML-DSA-65`. */
export const DEFAULT_ALLOWED_BUCKET_ALGS: readonly string[] = ["ML-DSA-65"];

/** Default reader policy for linked `application/shc2` cards: post-quantum `ML-DSA-65`. */
export const DEFAULT_ALLOWED_LINKED_ALGS: readonly number[] = [AUTH_ALG.ML_DSA_65];

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------------------
// JWKS, AKP (RFC 9964 / ML-DSA-65), & EC (RFC 7517 / P-384 ES384) Helpers
// ---------------------------------------------------------------------------

export interface AkpJwk {
  kty: "AKP";
  alg: string;
  pub: string;
  kid?: string;
  use?: string;
  key_ops?: string[];
}

export interface EcJwk {
  kty: "EC";
  crv: "P-384";
  x: string;
  y: string;
  alg?: string;
  kid?: string;
  use?: string;
  key_ops?: string[];
}

export type IssuerJwk = AkpJwk | EcJwk;

export interface Jwks {
  keys: IssuerJwk[];
}

/** Normalizes an HTTPS issuer identifier (`issuer.example.org` or `https://...`) to a canonical `https://...` base URL without trailing slash. Rejects `http://`, relative paths, and malformed issuers. */
export function normalizeIssUrl(iss: string): string {
  return `https://${validateWireIss(iss.trim(), { allowHttpsScheme: true })}`;
}

function canonicalHttpsIssOrNull(iss: string): string | null {
  try {
    return validateWireIss(iss.trim(), { allowHttpsScheme: true });
  } catch {
    return null;
  }
}

function issMatches(a: string, b: string): boolean {
  const normA = canonicalHttpsIssOrNull(a);
  const normB = canonicalHttpsIssOrNull(b);
  return normA !== null && normB !== null && normA === normB;
}

/**
 * Computes RFC 7638 / RFC 9964 canonical JWK thumbprint (base64url SHA-256).
 * - For `kty: "AKP"`, hashes `{"alg":"...","kty":"AKP","pub":"..."}` in exact lexicographical key order.
 * - For `kty: "EC"`, hashes `{"crv":"...","kty":"EC","x":"...","y":"..."}` in exact lexicographical key order.
 */
export async function jwkThumbprint(jwk: Record<string, any>): Promise<string> {
  let canonical: string;
  if (jwk.kty === "AKP") {
    if (typeof jwk.alg !== "string" || typeof jwk.pub !== "string") {
      throw new Error("AKP JWK requires string alg and pub fields");
    }
    canonical = JSON.stringify({ alg: jwk.alg, kty: "AKP", pub: jwk.pub });
  } else if (jwk.kty === "EC") {
    if (typeof jwk.crv !== "string" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
      throw new Error("EC JWK requires string crv, x, and y fields");
    }
    canonical = JSON.stringify({ crv: jwk.crv, kty: "EC", x: jwk.x, y: jwk.y });
  } else if (jwk.kty === "OKP") {
    canonical = JSON.stringify({ crv: jwk.crv, kty: "OKP", x: jwk.x });
  } else {
    throw new Error(`unsupported JWK kty for thumbprint: ${String(jwk.kty)}`);
  }
  return b64uEncode(await sha256(enc.encode(canonical)));
}

/** Exports a WebCrypto ML-DSA public key as an RFC 9964 AKP JWK with `kid` (defaults to RFC 9964 thumbprint). */
export async function exportAkpJwk(publicKey: CryptoKey, kid?: string): Promise<AkpJwk> {
  const raw = (await crypto.subtle.exportKey("jwk", publicKey)) as Record<string, any>;
  if (raw.kty !== "AKP" || typeof raw.pub !== "string" || typeof raw.alg !== "string") {
    throw new Error(`expected AKP public key JWK, got kty=${String(raw.kty)}`);
  }
  const jwk: AkpJwk = {
    kty: "AKP",
    alg: raw.alg,
    pub: raw.pub,
    use: "sig",
    kid: kid ?? (await jwkThumbprint(raw)),
  };
  return jwk;
}

/** Extracts raw public key bytes from an AKP JWK. */
export function akpPubKeyFromJwk(jwk: AkpJwk): Uint8Array {
  if (jwk.kty !== "AKP" || typeof jwk.pub !== "string") {
    throw new Error("not a valid AKP JWK");
  }
  const bytes = b64uDecode(jwk.pub);
  if (jwk.alg === "ML-DSA-65" && bytes.length !== ML_DSA_65_PK_BYTES) {
    throw new Error(`ML-DSA-65 public key must be ${ML_DSA_65_PK_BYTES} bytes, got ${bytes.length}`);
  }
  return bytes;
}

/** Exports a WebCrypto P-384 public key as an RFC 7517 EC JWK (`alg: "ES384"`, `kid` defaults to RFC 7638 thumbprint). */
export async function exportEcJwk(publicKey: CryptoKey, kid?: string): Promise<EcJwk> {
  const raw = (await crypto.subtle.exportKey("jwk", publicKey)) as Record<string, any>;
  if (raw.kty !== "EC" || raw.crv !== "P-384" || typeof raw.x !== "string" || typeof raw.y !== "string") {
    throw new Error(`expected EC P-384 public key JWK, got kty=${String(raw.kty)}, crv=${String(raw.crv)}`);
  }
  const jwk: EcJwk = {
    kty: "EC",
    crv: "P-384",
    x: raw.x,
    y: raw.y,
    alg: "ES384",
    use: "sig",
    kid: kid ?? (await jwkThumbprint(raw)),
  };
  return jwk;
}

/**
 * Extracts deterministic 97-byte uncompressed SEC1 public key bytes (`0x04 || x(48 B) || y(48 B)`)
 * from an EC P-384 JWK. Rejects coordinates whose decoded length is not 48 bytes.
 */
export function ecPubKeyBytesFromJwk(jwk: EcJwk): Uint8Array {
  if (jwk.kty !== "EC" || jwk.crv !== "P-384" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
    throw new Error("not a valid EC P-384 JWK");
  }
  const x = b64uDecode(jwk.x);
  const y = b64uDecode(jwk.y);
  if (x.length !== 48 || y.length !== 48) {
    throw new Error(`EC P-384 JWK coordinates must be 48 bytes each, got x=${x.length}, y=${y.length}`);
  }
  const out = new Uint8Array(ES384_PK_BYTES);
  out[0] = 0x04;
  out.set(x, 1);
  out.set(y, 49);
  return out;
}

/**
 * Verifies an ECDSA P-384 / SHA-384 signature (96-byte raw IEEE P1363 `r || s`).
 * Classical transitional inline-QR algorithm (`AUTH_ALG.ES384 = 4`).
 * Never throws; returns `false` on any key, encoding, or cryptographic verification error.
 */
export async function verifyEs384(
  publicKeyOrJwk: CryptoKey | EcJwk | Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  if (signature.length !== ES384_SIG_BYTES) return false;
  try {
    let key: CryptoKey;
    if (publicKeyOrJwk instanceof Uint8Array) {
      if (publicKeyOrJwk.length !== ES384_PK_BYTES || publicKeyOrJwk[0] !== 0x04) {
        return false;
      }
      key = await crypto.subtle.importKey(
        "raw",
        asBufferSource(publicKeyOrJwk),
        { name: "ECDSA", namedCurve: "P-384" },
        false,
        ["verify"],
      );
    } else if (typeof CryptoKey !== "undefined" && publicKeyOrJwk instanceof CryptoKey) {
      key = publicKeyOrJwk;
    } else if (publicKeyOrJwk && typeof publicKeyOrJwk === "object" && "kty" in publicKeyOrJwk) {
      const jwk = publicKeyOrJwk as EcJwk;
      if (jwk.kty !== "EC" || jwk.crv !== "P-384" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
        return false;
      }
      ecPubKeyBytesFromJwk(jwk);
      key = await crypto.subtle.importKey(
        "jwk",
        { kty: "EC", crv: "P-384", x: jwk.x, y: jwk.y },
        { name: "ECDSA", namedCurve: "P-384" },
        false,
        ["verify"],
      );
    } else {
      return false;
    }
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-384" },
      key,
      asBufferSource(signature),
      asBufferSource(message),
    );
  } catch {
    return false;
  }
}

/** Computes the deterministic 8-byte `kidPrefix` (`SHA-256(UTF-8(kid))[0..8]`) for signed-card `iss-kid` key references. */
export async function kidPrefix8(kid: string): Promise<Uint8Array> {
  return (await sha256(enc.encode(kid))).slice(0, 8);
}

/** Computes an 8-byte `key-hint` (`SHA-256(pubKeyBytes)[0..8]`) for signed-card `key-hint` references. */
export async function keyHint8(pubKeyBytes: Uint8Array): Promise<Uint8Array> {
  return (await sha256(pubKeyBytes)).slice(0, 8);
}

async function fetchJwksFromUrl(url: string, fetchFn: FetchLike = fetch): Promise<Jwks> {
  const res = await fetchFn(url, { method: "GET", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
  if (!res.ok) {
    throw new Error(`failed to fetch JWKS from ${url}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as Jwks;
  if (!data || !Array.isArray(data.keys)) {
    throw new Error(`invalid JWKS from ${url}: missing keys array`);
  }
  return data;
}

/** Fetches `<iss>/.well-known/jwks.json` over HTTPS (`iss` must be a valid HTTPS issuer). */
export async function fetchJwks(iss: string, fetchFn: FetchLike = fetch): Promise<Jwks> {
  return fetchJwksFromUrl(`${normalizeIssUrl(iss)}/.well-known/jwks.json`, fetchFn);
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function isSigningJwk(k: IssuerJwk): boolean {
  if (k.use !== undefined && k.use !== "sig") return false;
  if (Array.isArray(k.key_ops) && !k.key_ops.includes("verify")) return false;
  return true;
}

/** Maximum number of colliding candidate JWKs tried per signed-card verification. */
export const MAX_KEY_CANDIDATES = 4;

/**
 * Matches up to `maxCandidates` signing JWKs strictly by `algId` and the declared `keyRef.kind`:
 * - Ignores keys whose `use` is set to anything other than `"sig"` or whose `key_ops` omits `"verify"`.
 * - `AUTH_ALG.ML_DSA_65`: considers only `kty === "AKP" && alg === "ML-DSA-65"`; `key-hint` hashes `akpPubKeyFromJwk(k)`.
 * - `AUTH_ALG.ES384`: considers only `kty === "EC" && crv === "P-384" && (!alg || alg === "ES384")`; `key-hint` hashes `ecPubKeyBytesFromJwk(k)`.
 * - `iss-kid`: matches `kidPrefix8(jwk.kid)` (or `kidPrefix8(jwkThumbprint(jwk))` when `jwk.kid` is absent) ONLY — never `keyHint8(pub)`.
 * - `key-hint`: matches `keyHint8(pubBytes)` ONLY — never `kid`.
 */
export async function findJwksForKeyRef(
  jwks: Jwks,
  keyRef: KeyRef,
  algId: number,
  maxCandidates = MAX_KEY_CANDIDATES,
): Promise<IssuerJwk[]> {
  if (algId !== AUTH_ALG.ML_DSA_65 && algId !== AUTH_ALG.ES384) return [];
  if (maxCandidates <= 0) return [];
  const matches: IssuerJwk[] = [];
  for (const k of jwks.keys) {
    if (!isSigningJwk(k)) continue;
    if (algId === AUTH_ALG.ML_DSA_65) {
      if (k.kty !== "AKP" || k.alg !== "ML-DSA-65") continue;
    } else {
      if (k.kty !== "EC" || k.crv !== "P-384" || (k.alg && k.alg !== "ES384")) continue;
    }
    try {
      if (keyRef.kind === "iss-kid") {
        const kidStr = typeof k.kid === "string" && k.kid.length > 0 ? k.kid : await jwkThumbprint(k);
        const prefix = await kidPrefix8(kidStr);
        if (bytesEqual(prefix, keyRef.kidPrefix)) {
          matches.push(k);
          if (matches.length >= maxCandidates) break;
        }
      } else {
        const pubBytes = k.kty === "AKP" ? akpPubKeyFromJwk(k) : ecPubKeyBytesFromJwk(k);
        const hint = await keyHint8(pubBytes);
        if (bytesEqual(hint, keyRef.hint)) {
          matches.push(k);
          if (matches.length >= maxCandidates) break;
        }
      }
    } catch {
      continue;
    }
  }
  return matches;
}

/**
 * Matches the first signing JWK strictly by `algId` and the declared `keyRef.kind`.
 * Backward-compatible wrapper around `findJwksForKeyRef(jwks, keyRef, algId, 1)`.
 */
export async function findJwkForKeyRef(jwks: Jwks, keyRef: KeyRef, algId: number): Promise<IssuerJwk | null> {
  const matches = await findJwksForKeyRef(jwks, keyRef, algId, 1);
  return matches[0] ?? null;
}

function findJwkByKid(jwks: Jwks, kid: string | undefined, alg = "ML-DSA-65"): AkpJwk | null {
  const candidates = jwks.keys.filter(
    (k): k is AkpJwk => k.kty === "AKP" && k.alg === alg && isSigningJwk(k),
  );
  if (kid) {
    return candidates.find((k) => k.kid === kid) ?? null;
  }
  return candidates.length === 1 ? candidates[0]! : null;
}

// ---------------------------------------------------------------------------
// Signed Cards — Inline Binary Signature (ML-DSA-65 PQ default & ES384 classical transitional)
// ---------------------------------------------------------------------------

/** Default reader policy for inline signed-card verification: post-quantum `ML-DSA-65` and classical transitional `ES384`. */
export const DEFAULT_ALLOWED_INLINE_ALGS: readonly number[] = [AUTH_ALG.ML_DSA_65, AUTH_ALG.ES384];

/** Computes the 32-byte SHA-256 binding digest for a scanned card's inner body. */
export async function computePreviewBinding(previewInnerBody: Uint8Array): Promise<Uint8Array> {
  return sha256(previewInnerBody);
}

export interface SignCardInlineOptions {
  card: Card | Uint8Array;
  privateKey: CryptoKey;
  keyRef: KeyRef;
  /** Signature algorithm ID (`AUTH_ALG.ML_DSA_65 = 1` post-quantum default, or `AUTH_ALG.ES384 = 4` classical transitional). */
  algId?: number;
  /** Optional 32-byte SHA-256 binding to a card's inner body (`bind_kind = 0x01`). */
  bindsSha256?: Uint8Array;
  /** Convenience alternative to `bindsSha256`: hashes the bound card's inner body with SHA-256. */
  previewInnerBody?: Uint8Array;
}

/**
 * Signs an inner card body and wraps it in a signed-card authentication wrapper.
 * Supports `AUTH_ALG.ML_DSA_65` (default, post-quantum) and `AUTH_ALG.ES384` (ECDSA P-384 / SHA-384, classical transitional).
 */
export async function signCardInline(opts: SignCardInlineOptions): Promise<Uint8Array> {
  const algId = opts.algId ?? AUTH_ALG.ML_DSA_65;
  if (algId !== AUTH_ALG.ML_DSA_65 && algId !== AUTH_ALG.ES384) {
    throw new Error(
      `signCardInline supports AUTH_ALG.ML_DSA_65 (${AUTH_ALG.ML_DSA_65}) and AUTH_ALG.ES384 (${AUTH_ALG.ES384}), got ${algId}`,
    );
  }
  let bindsSha256 = opts.bindsSha256;
  if (opts.previewInnerBody !== undefined) {
    const computed = await computePreviewBinding(opts.previewInnerBody);
    if (bindsSha256 !== undefined && !bytesEqual(bindsSha256, computed)) {
      throw new Error("bindsSha256 does not match sha256(previewInnerBody)");
    }
    bindsSha256 = computed;
  }
  const rawBody = opts.card instanceof Uint8Array ? opts.card : packInnerBody(opts.card);
  const sigInput = buildInlineSigInput(algId, opts.keyRef, rawBody, bindsSha256);
  let sig: Uint8Array;
  if (algId === AUTH_ALG.ML_DSA_65) {
    sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, opts.privateKey, asBufferSource(sigInput)));
  } else {
    sig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-384" }, opts.privateKey, asBufferSource(sigInput)),
    );
    if (sig.length !== ES384_SIG_BYTES) {
      throw new Error(`ECDSA P-384 signature must be ${ES384_SIG_BYTES} bytes, got ${sig.length}`);
    }
  }
  return packAuthInline({ algId, keyRef: opts.keyRef, bindsSha256, sig, inner: rawBody });
}

export interface VerifyCardInlineOptions {
  /** Direct raw public key bytes (1,952 B for `ML-DSA-65`; 97 B uncompressed SEC1 `0x04 || x || y` for `ES384`). */
  publicKeyBytes?: Uint8Array;
  /**
   * Optional pre-fetched JWKS (skips fetching `<iss>/.well-known/jwks.json`).
   * Callers supplying a cached or pinned JWKS should also pass `jwksIssuer` so
   * `keyRef.iss` is verified to match the JWKS's authoritative issuer.
   */
  jwks?: Jwks;
  /** Authoritative issuer for `opts.jwks`; when provided with `iss-kid`, must match `keyRef.iss`. */
  jwksIssuer?: string;
  fetchFn?: FetchLike;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  /**
   * Reader algorithm policy (defaults to `[AUTH_ALG.ML_DSA_65, AUTH_ALG.ES384]`).
   * Strict post-quantum-only readers may set `allowedAlgs: [AUTH_ALG.ML_DSA_65]`; any card whose
   * `alg_id` is not in `allowedAlgs` (or is unimplemented) returns `status: "unsupported-alg"`.
   */
  allowedAlgs?: readonly number[];
  /** Expected 32-byte SHA-256 card binding (`bindsSha256`) for fetched linked records. */
  expectedBindsSha256?: Uint8Array;
  /** Convenience alternative to `expectedBindsSha256`: raw inner card body of the scanned card. */
  previewInnerBody?: Uint8Array;
}

export interface InlineVerifyResult {
  valid: boolean;
  /** Structured verification outcome for reader trust labeling (D2). */
  status: InlineVerifyStatus;
  /** True when the cryptographic signature itself verified (even if card binding mismatched). */
  sigValid: boolean;
  algId: number;
  /** Human-readable algorithm name (e.g., `"ML-DSA-65"`, `"ES384"`). */
  algName: string;
  /** True when `algId` is a post-quantum signature algorithm (`ML-DSA-65`), false for classical transitional (`ES384`) or unknown algorithms. */
  postQuantum: boolean;
  keyRef: KeyRef;
  iss?: string;
  kid?: string;
  bindsSha256?: Uint8Array;
  bindsSha256Hex?: string;
  expectedBindsSha256Hex?: string;
  /**
   * When `expectedBindsSha256` or `previewInnerBody` is provided:
   * `true` if `env.bindsSha256` matches byte-for-byte, `false` if missing or mismatched.
   * `undefined` when no expected card binding was requested.
   */
  previewBound?: boolean;
  error?: string;
  reason?: string;
  inner: Card & { rawBody: Uint8Array };
}

/** Alias for `InlineVerifyResult`. */
export type VerifyCardInlineResult = InlineVerifyResult;

/**
 * Verifies a signed card authentication wrapper BEFORE any codec runs.
 * Enforces `allowedAlgs` policy, resolves the issuer key from `publicKeyBytes`, `jwks`, or
 * `<iss>/.well-known/jwks.json` matching strictly by `algId` and `keyRef.kind`, and optionally
 * enforces `bindsSha256` binding.
 */
export async function verifyCardInline(
  cardOrEnvelope: Uint8Array | ParsedEnvelope,
  opts: VerifyCardInlineOptions = {},
): Promise<InlineVerifyResult> {
  const envelope = cardOrEnvelope instanceof Uint8Array ? parseEnvelope(cardOrEnvelope) : cardOrEnvelope;
  if (envelope.auth.kind !== "inline-sig") {
    throw new Error(`expected inline-sig auth envelope, got ${envelope.auth.kind}`);
  }
  const { algId, keyRef, bindsSha256, sig, sigInput } = envelope.auth;
  const algName = authAlgName(algId);
  const postQuantum = isPostQuantumAlg(algId);
  const iss = keyRef.kind === "iss-kid" ? keyRef.iss : undefined;
  const bindsSha256Hex = bindsSha256 ? hex(bindsSha256) : undefined;

  let expectedBindsSha256 = opts.expectedBindsSha256;
  if (opts.previewInnerBody !== undefined) {
    const computed = await computePreviewBinding(opts.previewInnerBody);
    if (expectedBindsSha256 !== undefined && !bytesEqual(expectedBindsSha256, computed)) {
      throw new Error("expectedBindsSha256 does not match sha256(previewInnerBody)");
    }
    expectedBindsSha256 = computed;
  }
  if (expectedBindsSha256 !== undefined && expectedBindsSha256.length !== 32) {
    throw new Error(`expectedBindsSha256 must be 32 bytes, got ${expectedBindsSha256.length}`);
  }
  const expectedBindsSha256Hex = expectedBindsSha256 ? hex(expectedBindsSha256) : undefined;
  const previewBound =
    expectedBindsSha256 !== undefined
      ? Boolean(bindsSha256 && bytesEqual(bindsSha256, expectedBindsSha256))
      : undefined;

  const base = {
    algId,
    algName,
    postQuantum,
    keyRef,
    iss,
    ...(bindsSha256 ? { bindsSha256, bindsSha256Hex } : {}),
    ...(expectedBindsSha256Hex !== undefined ? { expectedBindsSha256Hex, previewBound } : {}),
    inner: envelope.inner,
  };

  const allowedAlgs = opts.allowedAlgs ?? DEFAULT_ALLOWED_INLINE_ALGS;
  const isImplemented = algId === AUTH_ALG.ML_DSA_65 || algId === AUTH_ALG.ES384;
  if (!isImplemented || !allowedAlgs.includes(algId)) {
    const msg = !isImplemented
      ? `unsupported alg_id ${algId} (${algName})`
      : `algorithm ${algName} (alg_id ${algId}) is disallowed by reader policy`;
    return { ...base, valid: false, status: "unsupported-alg", sigValid: false, error: msg, reason: msg };
  }

  let sigValid = false;
  let kid: string | undefined;

  if (opts.publicKeyBytes) {
    sigValid =
      algId === AUTH_ALG.ML_DSA_65
        ? await verifyMlDsa65(opts.publicKeyBytes, sigInput, sig, opts.wasmBytes, { forceWasm: opts.forceWasm })
        : await verifyEs384(opts.publicKeyBytes, sigInput, sig);
  } else {
    if (opts.jwks && opts.jwksIssuer !== undefined && keyRef.kind === "iss-kid") {
      if (!issMatches(opts.jwksIssuer, keyRef.iss)) {
        const msg = `JWKS issuer "${opts.jwksIssuer}" does not match card issuer "${keyRef.iss}"`;
        return { ...base, valid: false, status: "key-not-found", sigValid: false, error: msg, reason: msg };
      }
    }

    let jwks = opts.jwks;
    if (!jwks && keyRef.kind === "iss-kid") {
      try {
        jwks = await fetchJwks(keyRef.iss, opts.fetchFn);
      } catch (e) {
        const msg = (e as Error).message;
        return { ...base, valid: false, status: "unreachable", sigValid: false, error: msg, reason: msg };
      }
    }
    if (!jwks) {
      const msg = "no publicKeyBytes or JWKS available";
      return { ...base, valid: false, status: "key-not-found", sigValid: false, error: msg, reason: msg };
    }

    const candidates = await findJwksForKeyRef(jwks, keyRef, algId);
    if (candidates.length === 0) {
      const msg = `no matching ${algName} key in JWKS`;
      return { ...base, valid: false, status: "key-not-found", sigValid: false, error: msg, reason: msg };
    }

    kid = candidates[0]?.kid;
    for (const candidate of candidates) {
      let ok = false;
      if (algId === AUTH_ALG.ML_DSA_65) {
        let candidatePub: Uint8Array;
        try {
          candidatePub = akpPubKeyFromJwk(candidate as AkpJwk);
        } catch {
          continue;
        }
        ok = await verifyMlDsa65(candidatePub, sigInput, sig, opts.wasmBytes, { forceWasm: opts.forceWasm });
      } else {
        ok = await verifyEs384(candidate as EcJwk, sigInput, sig);
      }
      if (ok) {
        sigValid = true;
        kid = candidate.kid;
        break;
      }
    }
  }

  if (!sigValid) {
    const msg = `${algName} signature verification failed`;
    return { ...base, valid: false, status: "bad-sig", sigValid: false, kid, error: msg, reason: msg };
  }

  if (expectedBindsSha256 !== undefined && !previewBound) {
    const msg = bindsSha256
      ? "Remote SHC2 card is not bound to this QR preview (binds_sha256 mismatch)"
      : "Remote SHC2 card is not bound to this QR preview (missing binds_sha256)";
    return {
      ...base,
      valid: false,
      status: "unbound",
      sigValid: true,
      kid,
      previewBound: false,
      error: msg,
      reason: msg,
    };
  }

  return {
    ...base,
    valid: true,
    status: "ok",
    sigValid: true,
    kid,
  };
}

// ---------------------------------------------------------------------------
// Hash-Listed Cards — ML-DSA-65-Signed Static Hash Buckets
// ---------------------------------------------------------------------------

export interface HashBucketPayload {
  iss: string;
  prefix: string;
  iat: number;
  exp?: number;
  hashes: string[];
  revoked?: string[];
}

export interface VerifyHashBucketOptions {
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  /** Override current Unix timestamp in seconds (for expiry checks). */
  now?: number;
  /** Expected issuer; when provided, `payload.iss` must match unconditionally. */
  expectedIss?: string;
  /** Expected hex prefix; when provided, `payload.prefix` must match case-insensitively. */
  expectedPrefix?: string;
  /** Reader policy for allowed bucket JWS `alg` values (defaults to `DEFAULT_ALLOWED_BUCKET_ALGS`). */
  allowedBucketAlgs?: readonly string[];
}

export interface HashBucketVerifyResult {
  valid: boolean;
  /** Structured verification outcome for reader trust labeling (D2). */
  status: HashBucketVerifyStatus;
  revoked?: boolean;
  expired?: boolean;
  iss?: string;
  kid?: string;
  prefix?: string;
  reason?: string;
  payload?: HashBucketPayload;
}

/** Computes the domain-separated hash-listed card digest: `SHA-256("shc2-hash-v1\0" || salt || innerRawBody)`. */
export async function computeSaltedCardHash(salt: Uint8Array, innerRawBody: Uint8Array): Promise<Uint8Array> {
  return sha256(buildHashDigestInput(salt, innerRawBody));
}

/** Signs a hash bucket object with ML-DSA-65 into a compact JWS (`alg: "ML-DSA-65", typ: "shc2-hash-bucket+jwt"`). */
export async function signHashBucket(
  bucketObj: HashBucketPayload,
  privateKey: CryptoKey,
  kid: string,
): Promise<string> {
  const headerB64u = b64uEncode(
    enc.encode(JSON.stringify({ alg: "ML-DSA-65", typ: HASH_BUCKET_JWS_TYP, kid })),
  );
  const payloadB64u = b64uEncode(enc.encode(JSON.stringify(bucketObj)));
  const signingInput = enc.encode(`${headerB64u}.${payloadB64u}`);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, privateKey, signingInput));
  return `${headerB64u}.${payloadB64u}.${b64uEncode(sig)}`;
}

const LIST_PREFIX = /^(?:[0-9a-f]{2}|[0-9a-f]{4})?$/i;

export function listFilename(prefix: string): string {
  if (!LIST_PREFIX.test(prefix)) throw new Error("Expected zero, two or four hex digits");
  return (prefix.toLowerCase() || "all") + ".json";
}

/**
 * Verifies a signed hash bucket:
 * 1. Verifies the bucket's JWS header (`alg === "ML-DSA-65"`, `typ === "shc2-hash-bucket+jwt"`) and signature against `jwks`.
 * 2. Requires `iss` (non-empty string), `prefix` (zero, two or four hex digits), `iat` (finite integer), and `hashes` (array).
 * 3. Enforces `expectedIss` and `expectedPrefix` when provided, optional `exp`, `revoked` list, and membership in `hashes`.
 */
export async function verifyHashBucket(
  bucketJson: string | { jws: string },
  jwks: Jwks,
  expectedHashHex: string,
  wasmOrOpts?: Uint8Array | VerifyHashBucketOptions,
): Promise<HashBucketVerifyResult> {
  const opts: VerifyHashBucketOptions =
    wasmOrOpts instanceof Uint8Array ? { wasmBytes: wasmOrOpts } : (wasmOrOpts ?? {});
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const wantHex = expectedHashHex.toLowerCase();

  let jws: string;
  if (typeof bucketJson === "string") {
    const trimmed = bucketJson.trim();
    if (trimmed.startsWith("{")) {
      let parsed: any;
      try {
        parsed = JSON.parse(trimmed);
      } catch (e) {
        return { valid: false, status: "bad-list-sig", reason: `invalid bucket JSON: ${(e as Error).message}` };
      }
      if (typeof parsed?.jws !== "string") {
        return { valid: false, status: "bad-list-sig", reason: "bucket JSON missing jws string" };
      }
      jws = parsed.jws;
    } else {
      jws = trimmed;
    }
  } else if (bucketJson && typeof bucketJson.jws === "string") {
    jws = bucketJson.jws;
  } else {
    return { valid: false, status: "bad-list-sig", reason: "invalid bucket format" };
  }

  const parts = jws.split(".");
  if (parts.length !== 3) {
    return { valid: false, status: "bad-list-sig", reason: "malformed bucket JWS" };
  }
  const [headerB64u, payloadB64u, sigB64u] = parts as [string, string, string];

  let header: Record<string, any>;
  let payload: Record<string, any>;
  let sig: Uint8Array;
  try {
    header = JSON.parse(dec.decode(b64uDecode(headerB64u)));
    payload = JSON.parse(dec.decode(b64uDecode(payloadB64u)));
    sig = b64uDecode(sigB64u);
  } catch (e) {
    return { valid: false, status: "bad-list-sig", reason: `failed to decode bucket JWS: ${(e as Error).message}` };
  }

  if (!header || typeof header !== "object" || Array.isArray(header)) {
    return { valid: false, status: "bad-list-sig", reason: "bucket JWS header must be an object" };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { valid: false, status: "bad-list-sig", reason: "bucket JWS payload must be an object" };
  }

  const kid = typeof header.kid === "string" ? header.kid : undefined;

  if (header.typ !== HASH_BUCKET_JWS_TYP) {
    return {
      valid: false,
      status: "bad-list-sig",
      kid,
      reason: `invalid bucket JWS typ: expected "${HASH_BUCKET_JWS_TYP}", got ${JSON.stringify(header.typ)}`,
    };
  }
  if (typeof header.alg !== "string" || header.alg.length === 0) {
    return {
      valid: false,
      status: "bad-list-sig",
      kid,
      reason: `missing or invalid bucket JWS alg: ${String(header.alg)}`,
    };
  }
  const allowedBucketAlgs = opts.allowedBucketAlgs ?? DEFAULT_ALLOWED_BUCKET_ALGS;
  if (!allowedBucketAlgs.includes(header.alg) || header.alg !== "ML-DSA-65") {
    const reason =
      header.alg !== "ML-DSA-65"
        ? `unsupported bucket JWS alg: ${header.alg}`
        : `bucket JWS alg ${header.alg} is disallowed by reader policy`;
    return { valid: false, status: "unsupported-alg", kid, reason };
  }

  const jwk = findJwkByKid(jwks, kid, "ML-DSA-65");
  if (!jwk) {
    return { valid: false, status: "bad-list-sig", kid, reason: "no matching ML-DSA-65 key in JWKS" };
  }
  let pubBytes: Uint8Array;
  try {
    pubBytes = akpPubKeyFromJwk(jwk);
  } catch (e) {
    return {
      valid: false,
      status: "bad-list-sig",
      kid,
      reason: `invalid ML-DSA-65 JWK public key: ${(e as Error).message}`,
    };
  }
  const sigOk = await verifyMlDsa65(
    pubBytes,
    enc.encode(`${headerB64u}.${payloadB64u}`),
    sig,
    opts.wasmBytes,
    { forceWasm: opts.forceWasm },
  );
  if (!sigOk) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: typeof payload.iss === "string" ? payload.iss : undefined,
      kid,
      prefix: typeof payload.prefix === "string" ? payload.prefix : undefined,
      reason: "bucket ML-DSA-65 signature invalid",
    };
  }

  // Required claims per spec/auth.md (Finding #8): iss, prefix, iat, hashes must all be present and valid.
  if (typeof payload.iss !== "string" || payload.iss.trim().length === 0) {
    return { valid: false, status: "bad-list-sig", kid, reason: "bucket payload missing required iss claim" };
  }
  if (canonicalHttpsIssOrNull(payload.iss) === null) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: payload.iss,
      kid,
      reason: `bucket payload iss "${payload.iss}" is not a valid HTTPS issuer`,
    };
  }
  if (typeof payload.prefix !== "string" || !LIST_PREFIX.test(payload.prefix)) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: payload.iss,
      kid,
      reason: "bucket payload missing or invalid hex prefix claim",
    };
  }
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat) || !Number.isInteger(payload.iat)) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: payload.iss,
      kid,
      prefix: payload.prefix,
      reason: "bucket payload missing required integer iat claim",
    };
  }
  if (!Array.isArray(payload.hashes)) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: payload.iss,
      kid,
      prefix: payload.prefix,
      reason: "bucket payload missing hashes array",
    };
  }

  const typedPayload = payload as HashBucketPayload;
  if (!Number.isSafeInteger(now) || typedPayload.iat > now) {
    return { valid: false, status: "bad-list-sig", reason: "invalid clock or future bucket iat" };
  }
  const inList = (h: unknown) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)
    && h.startsWith(typedPayload.prefix.toLowerCase());
  if (!typedPayload.hashes.every(inList) || (typedPayload.revoked !== undefined &&
      (!Array.isArray(typedPayload.revoked) || !typedPayload.revoked.every(inList)))) {
    return { valid: false, status: "bad-list-sig", reason: "invalid digest in hashes or revoked" };
  }

  if (typedPayload.exp !== undefined) {
    if (typeof typedPayload.exp !== "number" || !Number.isFinite(typedPayload.exp)) {
      return {
        valid: false,
        status: "bad-list-sig",
        iss: typedPayload.iss,
        kid,
        prefix: typedPayload.prefix,
        reason: "bucket payload exp claim must be a finite number",
        payload: typedPayload,
      };
    }
    if (now >= typedPayload.exp) {
      return {
        valid: false,
        status: "bad-list-sig",
        expired: true,
        iss: typedPayload.iss,
        kid,
        prefix: typedPayload.prefix,
        reason: `hash bucket expired at ${typedPayload.exp}`,
        payload: typedPayload,
      };
    }
  }

  if (opts.expectedIss !== undefined && !issMatches(typedPayload.iss, opts.expectedIss)) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: typedPayload.iss,
      kid,
      prefix: typedPayload.prefix,
      reason: `bucket issuer "${typedPayload.iss}" does not match card issuer "${opts.expectedIss}"`,
      payload: typedPayload,
    };
  }

  if (opts.expectedPrefix !== undefined && typedPayload.prefix.toLowerCase() !== opts.expectedPrefix.toLowerCase()) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: typedPayload.iss,
      kid,
      prefix: typedPayload.prefix,
      reason: `bucket prefix "${typedPayload.prefix}" does not match expected prefix "${opts.expectedPrefix}"`,
      payload: typedPayload,
    };
  }

  if (!wantHex.startsWith(typedPayload.prefix.toLowerCase())) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss: typedPayload.iss,
      kid,
      prefix: typedPayload.prefix,
      reason: `hash prefix mismatch: bucket is "${typedPayload.prefix}"`,
      payload: typedPayload,
    };
  }

  const revokedSet = new Set(
    (Array.isArray(typedPayload.revoked) ? typedPayload.revoked : [])
      .filter((h): h is string => typeof h === "string")
      .map((h) => h.toLowerCase()),
  );
  if (revokedSet.has(wantHex)) {
    return {
      valid: false,
      status: "revoked",
      revoked: true,
      iss: typedPayload.iss,
      kid,
      prefix: typedPayload.prefix,
      reason: "card hash has been revoked by issuer",
      payload: typedPayload,
    };
  }

  const hashes = typedPayload.hashes
    .filter((h): h is string => typeof h === "string")
    .map((h) => h.toLowerCase());
  if (!hashes.includes(wantHex)) {
    return {
      valid: false,
      status: "not-listed",
      iss: typedPayload.iss,
      kid,
      prefix: typedPayload.prefix,
      reason: "card hash not found in issuer bucket",
      payload: typedPayload,
    };
  }

  return {
    valid: true,
    status: "ok",
    revoked: false,
    expired: false,
    iss: typedPayload.iss,
    kid,
    prefix: typedPayload.prefix,
    payload: typedPayload,
  };
}

export interface VerifyCardOnlineHashBucketOptions extends VerifyHashBucketOptions {
  fetchFn?: FetchLike;
  /** Number of hex chars in the bucket filename prefix (default: 4 => 65,536 static buckets). */
  prefixLen?: number;
  /**
   * Optional pre-fetched JWKS (skips fetching `/.well-known/jwks.json`).
   * Callers supplying a cached or pinned JWKS should also pass `jwksIssuer` so
   * the card's issuer is verified to match the JWKS's authoritative issuer.
   */
  jwks?: Jwks;
  /** Authoritative issuer for `opts.jwks`; when provided, must match the card's `iss`. */
  jwksIssuer?: string;
  /** Optional base URL override for local/tailnet demos instead of `https://${iss}`. */
  baseUrl?: string;
}

/**
 * Hash-listed card end-to-end verification:
 * Fetches `<base>/.well-known/shc2-hashes/<prefix>.json` + `<base>/.well-known/jwks.json`,
 * verifies the ML-DSA-65 signature and required claims on the bucket, checks issuer match,
 * prefix match, expiry, revocation, and membership.
 */
export async function verifyCardOnlineHashBucket(
  cardOrEnvelope: Uint8Array | ParsedEnvelope,
  opts: VerifyCardOnlineHashBucketOptions = {},
): Promise<HashBucketVerifyResult & { hashHex: string; prefix: string }> {
  const envelope = cardOrEnvelope instanceof Uint8Array ? parseEnvelope(cardOrEnvelope) : cardOrEnvelope;
  if (envelope.auth.kind !== "hash-bucket") {
    throw new Error(`expected hash-bucket auth envelope, got ${envelope.auth.kind}`);
  }
  const { iss, salt } = envelope.auth;
  const hashBytes = await computeSaltedCardHash(salt, envelope.inner.rawBody);
  const hashHex = hex(hashBytes);
  const prefixLen = opts.prefixLen ?? DEFAULT_HASH_BUCKET_PREFIX_LEN;
  if (![0, 2, 4].includes(prefixLen)) throw new Error("Expected prefixLen 0, 2 or 4");
  const prefix = hashHex.slice(0, prefixLen);

  if (opts.jwks && opts.jwksIssuer !== undefined && !issMatches(opts.jwksIssuer, iss)) {
    return {
      valid: false,
      status: "bad-list-sig",
      iss,
      hashHex,
      prefix,
      reason: `JWKS issuer "${opts.jwksIssuer}" does not match card issuer "${iss}"`,
    };
  }

  if (opts.allowedBucketAlgs && !opts.allowedBucketAlgs.includes("ML-DSA-65")) {
    return { valid: false, status: "unsupported-alg", iss, hashHex, prefix, reason: "ML-DSA-65 disabled" };
  }
  const fetchImpl = opts.fetchFn ?? fetch;
  const base = opts.baseUrl ? opts.baseUrl.replace(/\/+$/, "") : normalizeIssUrl(iss);
  const bucketUrl = `${base}/.well-known/shc2-hashes/${listFilename(prefix)}`;

  let bucketRes: Response;
  let jwks: Jwks;
  try {
    [bucketRes, jwks] = await Promise.all([
      fetchImpl(bucketUrl, { method: "GET", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" }),
      opts.jwks
        ? Promise.resolve(opts.jwks)
        : opts.baseUrl
          ? fetchJwksFromUrl(`${base}/.well-known/jwks.json`, fetchImpl)
          : fetchJwks(iss, fetchImpl),
    ]);
  } catch (e) {
    return {
      valid: false,
      status: "unreachable",
      iss,
      hashHex,
      prefix,
      reason: `could not reach issuer ${iss}: ${(e as Error).message}`,
    };
  }

  if (!bucketRes.ok) {
    return {
      valid: false,
      status: bucketRes.status === 404 ? "not-listed" : "unreachable",
      iss,
      hashHex,
      prefix,
      reason: `failed to fetch hash bucket ${bucketUrl}: HTTP ${bucketRes.status}`,
    };
  }
  const bucketText = await bucketRes.text();
  const res = await verifyHashBucket(bucketText, jwks, hashHex, {
    ...opts,
    expectedIss: iss,
    expectedPrefix: prefix,
  });
  if (res.valid && (!res.payload?.iss || !issMatches(res.payload.iss, iss))) {
    return {
      ...res,
      valid: false,
      status: "bad-list-sig",
      hashHex,
      prefix,
      reason: `bucket issuer "${res.payload?.iss ?? ""}" does not match card issuer "${iss}"`,
    };
  }
  return { ...res, hashHex, prefix };
}
