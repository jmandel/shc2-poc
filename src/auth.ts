// Composable Post-Quantum Authentication for Dense QR Cards (Modes D, E, F).
// Browser and Bun compatible (zero Node-only imports).
//
// - Mode D: Inline agile binary signature (ML-DSA-65) verified BEFORE codec decode.
// - Mode E: k-Anonymous ML-DSA-65-signed static hash buckets (`/.well-known/shc2-hashes/<prefix>.json`).
// - Mode F: SHLink-anchored ML-DSA-65 `.smart-health-card` JWS with `shc2_sha256` binding.

import {
  AUTH_ALG,
  buildHashDigestInput,
  buildInlineSigInput,
  packAuthSigned,
  packInnerBody,
  parseEnvelope,
  type Card,
  type KeyRef,
  type ParsedEnvelope,
} from "./card.ts";
import { hex, sha256 } from "./host.ts";
import { b64uDecode, b64uEncode, deflateRaw, inflateRaw } from "./shl.ts";
import { ML_DSA_65_PK_BYTES, verifyMlDsa65 } from "../verify/verifier.ts";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

// ---------------------------------------------------------------------------
// JWKS & AKP (RFC 9964 / ML-DSA-65) Helpers
// ---------------------------------------------------------------------------

export interface AkpJwk {
  kty: "AKP";
  alg: string;
  pub: string;
  kid?: string;
  use?: string;
  key_ops?: string[];
}

export interface Jwks {
  keys: AkpJwk[];
}

/** Normalizes an issuer identifier (`issuer.example.org` or explicit `http(s)://...`) to a base URL without trailing slash. */
export function normalizeIssUrl(iss: string): string {
  const trimmed = iss.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("/")) return trimmed;
  return `https://${trimmed}`;
}

function stripIssScheme(iss: string): string {
  return iss.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

/**
 * Computes RFC 7638 / RFC 9964 canonical JWK thumbprint (base64url SHA-256).
 * For `kty: "AKP"`, hashes `{"alg":"...","kty":"AKP","pub":"..."}` in exact lexicographical key order.
 */
export async function jwkThumbprint(jwk: Record<string, any>): Promise<string> {
  let canonical: string;
  if (jwk.kty === "AKP") {
    if (typeof jwk.alg !== "string" || typeof jwk.pub !== "string") {
      throw new Error("AKP JWK requires string alg and pub fields");
    }
    canonical = JSON.stringify({ alg: jwk.alg, kty: "AKP", pub: jwk.pub });
  } else if (jwk.kty === "EC") {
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

/** Computes an 8-byte `kidPrefix` for Mode D `iss-kid` key references. */
export async function kidPrefix8(kid: string): Promise<Uint8Array> {
  if (/^[A-Za-z0-9_-]{11,}$/.test(kid)) {
    const decoded = b64uDecode(kid);
    if (decoded.length >= 8) return decoded.slice(0, 8);
  }
  return (await sha256(enc.encode(kid))).slice(0, 8);
}

/** Computes an 8-byte `key-hint` (`SHA-256(pubKeyBytes)[0..8]`) for Mode D `key-hint` references. */
export async function keyHint8(pubKeyBytes: Uint8Array): Promise<Uint8Array> {
  return (await sha256(pubKeyBytes)).slice(0, 8);
}

/** Fetches `<iss>/.well-known/jwks.json`. */
export async function fetchJwks(iss: string, fetchFn: typeof fetch = fetch): Promise<Jwks> {
  const url = `${normalizeIssUrl(iss)}/.well-known/jwks.json`;
  const res = await fetchFn(url, { method: "GET" });
  if (!res.ok) {
    throw new Error(`failed to fetch JWKS from ${url}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as Jwks;
  if (!data || !Array.isArray(data.keys)) {
    throw new Error(`invalid JWKS from ${url}: missing keys array`);
  }
  return data;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function findJwkByPrefix8(jwks: Jwks, target8: Uint8Array, alg = "ML-DSA-65"): Promise<AkpJwk | null> {
  for (const k of jwks.keys) {
    if (k.kty !== "AKP" || k.alg !== alg) continue;
    if (k.kid) {
      if (/^[A-Za-z0-9_-]{11,}$/.test(k.kid)) {
        const d = b64uDecode(k.kid);
        if (d.length >= 8 && bytesEqual(d.subarray(0, 8), target8)) return k;
      }
      const kidHash = (await sha256(enc.encode(k.kid))).subarray(0, 8);
      if (bytesEqual(kidHash, target8)) return k;
    }
    const pubHash = (await sha256(akpPubKeyFromJwk(k))).subarray(0, 8);
    if (bytesEqual(pubHash, target8)) return k;
  }
  return null;
}

function findJwkByKid(jwks: Jwks, kid: string | undefined, alg = "ML-DSA-65"): AkpJwk | null {
  const candidates = jwks.keys.filter((k) => k.kty === "AKP" && k.alg === alg);
  if (kid) {
    return candidates.find((k) => k.kid === kid) ?? null;
  }
  return candidates.length === 1 ? candidates[0]! : null;
}

// ---------------------------------------------------------------------------
// Mode D — Inline Agile Binary Signature (ML-DSA-65)
// ---------------------------------------------------------------------------

export interface SignCardInlineOptions {
  card: Card | Uint8Array;
  privateKey: CryptoKey;
  keyRef: KeyRef;
  algId?: number;
}

/** Signs an inner card body with ML-DSA-65 and wraps it in a Mode D inline signature envelope. */
export async function signCardInline(opts: SignCardInlineOptions): Promise<Uint8Array> {
  const algId = opts.algId ?? AUTH_ALG.ML_DSA_65;
  if (algId !== AUTH_ALG.ML_DSA_65) {
    throw new Error(`signCardInline currently supports AUTH_ALG.ML_DSA_65 (${AUTH_ALG.ML_DSA_65}), got ${algId}`);
  }
  const rawBody = opts.card instanceof Uint8Array ? opts.card : packInnerBody(opts.card);
  const sigInput = buildInlineSigInput(algId, opts.keyRef, rawBody);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, opts.privateKey, sigInput));
  return packAuthSigned({ algId, keyRef: opts.keyRef, sig, inner: rawBody });
}

export interface VerifyCardInlineOptions {
  publicKeyBytes?: Uint8Array;
  jwks?: Jwks;
  fetchFn?: typeof fetch;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
}

export interface InlineVerifyResult {
  valid: boolean;
  algId: number;
  keyRef: KeyRef;
  iss?: string;
  kid?: string;
  reason?: string;
  inner: Card & { rawBody: Uint8Array };
}

/**
 * Verifies a Mode D inline-signed card envelope BEFORE any codec runs.
 * Resolves the issuer key from `publicKeyBytes`, `jwks`, or `<iss>/.well-known/jwks.json`.
 */
export async function verifyCardInline(
  cardOrEnvelope: Uint8Array | ParsedEnvelope,
  opts: VerifyCardInlineOptions = {},
): Promise<InlineVerifyResult> {
  const envelope = cardOrEnvelope instanceof Uint8Array ? parseEnvelope(cardOrEnvelope) : cardOrEnvelope;
  if (envelope.auth.kind !== "inline-sig") {
    throw new Error(`expected inline-sig auth envelope, got ${envelope.auth.kind}`);
  }
  const { algId, keyRef, sig, sigInput } = envelope.auth;
  const iss = keyRef.kind === "iss-kid" ? keyRef.iss : undefined;

  if (algId !== AUTH_ALG.ML_DSA_65) {
    return { valid: false, algId, keyRef, iss, reason: `unsupported alg_id ${algId}`, inner: envelope.inner };
  }

  let pubBytes = opts.publicKeyBytes;
  let kid: string | undefined;

  if (!pubBytes) {
    let jwks = opts.jwks;
    if (!jwks && keyRef.kind === "iss-kid") {
      jwks = await fetchJwks(keyRef.iss, opts.fetchFn);
    }
    if (!jwks) {
      return { valid: false, algId, keyRef, iss, reason: "no publicKeyBytes or JWKS available", inner: envelope.inner };
    }
    const target8 = keyRef.kind === "iss-kid" ? keyRef.kidPrefix : keyRef.hint;
    const matched = await findJwkByPrefix8(jwks, target8, "ML-DSA-65");
    if (!matched) {
      return { valid: false, algId, keyRef, iss, reason: "no matching ML-DSA-65 key in JWKS", inner: envelope.inner };
    }
    kid = matched.kid;
    pubBytes = akpPubKeyFromJwk(matched);
  }

  const valid = await verifyMlDsa65(pubBytes, sigInput, sig, opts.wasmBytes, { forceWasm: opts.forceWasm });
  return {
    valid,
    algId,
    keyRef,
    iss,
    kid,
    reason: valid ? undefined : "ML-DSA-65 signature verification failed",
    inner: envelope.inner,
  };
}

// ---------------------------------------------------------------------------
// Mode E — k-Anonymous ML-DSA-65-Signed Static Hash Buckets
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
}

export interface HashBucketVerifyResult {
  valid: boolean;
  revoked?: boolean;
  expired?: boolean;
  iss?: string;
  kid?: string;
  prefix?: string;
  reason?: string;
  payload?: HashBucketPayload;
}

/** Computes the domain-separated Mode E salted card digest: `SHA-256("shc2-hash-v1\0" || salt || innerRawBody)`. */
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
    enc.encode(JSON.stringify({ alg: "ML-DSA-65", typ: "shc2-hash-bucket+jwt", kid })),
  );
  const payloadB64u = b64uEncode(enc.encode(JSON.stringify(bucketObj)));
  const signingInput = enc.encode(`${headerB64u}.${payloadB64u}`);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, privateKey, signingInput));
  return `${headerB64u}.${payloadB64u}.${b64uEncode(sig)}`;
}

/**
 * Verifies a Mode E signed hash bucket:
 * 1. Verifies the bucket's ML-DSA-65 JWS signature against `jwks`.
 * 2. Checks optional `exp` timestamp and `revoked` list.
 * 3. Checks `expectedHashHex` membership in `hashes`.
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
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.jws !== "string") {
        return { valid: false, reason: "bucket JSON missing jws string" };
      }
      jws = parsed.jws;
    } else {
      jws = trimmed;
    }
  } else if (bucketJson && typeof bucketJson.jws === "string") {
    jws = bucketJson.jws;
  } else {
    return { valid: false, reason: "invalid bucket format" };
  }

  const parts = jws.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "malformed bucket JWS" };
  }
  const [headerB64u, payloadB64u, sigB64u] = parts as [string, string, string];

  let header: Record<string, any>;
  let payload: HashBucketPayload;
  let sig: Uint8Array;
  try {
    header = JSON.parse(dec.decode(b64uDecode(headerB64u)));
    payload = JSON.parse(dec.decode(b64uDecode(payloadB64u)));
    sig = b64uDecode(sigB64u);
  } catch (e) {
    return { valid: false, reason: `failed to decode bucket JWS: ${(e as Error).message}` };
  }

  if (header.alg !== "ML-DSA-65") {
    return { valid: false, reason: `unsupported bucket JWS alg: ${String(header.alg)}` };
  }

  const jwk = findJwkByKid(jwks, typeof header.kid === "string" ? header.kid : undefined, "ML-DSA-65");
  if (!jwk) {
    return { valid: false, kid: header.kid, reason: "no matching ML-DSA-65 key in JWKS" };
  }
  const pubBytes = akpPubKeyFromJwk(jwk);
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
      iss: payload.iss,
      kid: header.kid,
      prefix: payload.prefix,
      reason: "bucket ML-DSA-65 signature invalid",
    };
  }

  if (payload.exp !== undefined && now > payload.exp) {
    return {
      valid: false,
      expired: true,
      iss: payload.iss,
      kid: header.kid,
      prefix: payload.prefix,
      reason: `hash bucket expired at ${payload.exp}`,
      payload,
    };
  }

  if (payload.prefix && !wantHex.startsWith(payload.prefix.toLowerCase())) {
    return {
      valid: false,
      iss: payload.iss,
      kid: header.kid,
      prefix: payload.prefix,
      reason: `hash prefix mismatch: bucket is "${payload.prefix}"`,
      payload,
    };
  }

  const revokedSet = new Set((payload.revoked ?? []).map((h) => h.toLowerCase()));
  if (revokedSet.has(wantHex)) {
    return {
      valid: false,
      revoked: true,
      iss: payload.iss,
      kid: header.kid,
      prefix: payload.prefix,
      reason: "card hash has been revoked by issuer",
      payload,
    };
  }

  const hashes = Array.isArray(payload.hashes) ? payload.hashes.map((h) => h.toLowerCase()) : [];
  if (!hashes.includes(wantHex)) {
    return {
      valid: false,
      iss: payload.iss,
      kid: header.kid,
      prefix: payload.prefix,
      reason: "card hash not found in issuer bucket",
      payload,
    };
  }

  return {
    valid: true,
    revoked: false,
    expired: false,
    iss: payload.iss,
    kid: header.kid,
    prefix: payload.prefix,
    payload,
  };
}

export interface VerifyCardOnlineHashBucketOptions extends VerifyHashBucketOptions {
  fetchFn?: typeof fetch;
  /** Number of hex chars in the bucket filename prefix (default: 2 => 256 static buckets). */
  prefixLen?: number;
  /** Optional pre-fetched JWKS (skips fetching `/.well-known/jwks.json`). */
  jwks?: Jwks;
  /** Optional base URL override for local/tailnet demos instead of `https://${iss}`. */
  baseUrl?: string;
}

/**
 * Mode E end-to-end verification:
 * Fetches `<base>/.well-known/shc2-hashes/<prefix>.json` + `<base>/.well-known/jwks.json`,
 * verifies the ML-DSA-65 signature on the bucket, checks issuer match, expiry, revocation, and membership.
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
  const prefixLen = opts.prefixLen ?? 2;
  const prefix = hashHex.slice(0, prefixLen);

  const fetchImpl = opts.fetchFn ?? fetch;
  const base = opts.baseUrl ? opts.baseUrl.replace(/\/+$/, "") : normalizeIssUrl(iss);
  const bucketUrl = `${base}/.well-known/shc2-hashes/${prefix}.json`;

  const [bucketRes, jwks] = await Promise.all([
    fetchImpl(bucketUrl, { method: "GET" }),
    opts.jwks ? Promise.resolve(opts.jwks) : fetchJwks(base, fetchImpl),
  ]);

  if (!bucketRes.ok) {
    return {
      valid: false,
      iss,
      hashHex,
      prefix,
      reason: `failed to fetch hash bucket ${bucketUrl}: HTTP ${bucketRes.status}`,
    };
  }
  const bucketText = await bucketRes.text();
  const res = await verifyHashBucket(bucketText, jwks, hashHex, opts);
  if (res.valid && res.payload?.iss && stripIssScheme(res.payload.iss) !== stripIssScheme(iss)) {
    return {
      ...res,
      valid: false,
      hashHex,
      prefix,
      reason: `bucket issuer "${res.payload.iss}" does not match card issuer "${iss}"`,
    };
  }
  return { ...res, hashHex, prefix };
}

// ---------------------------------------------------------------------------
// Mode F — SHLink-Anchored ML-DSA-65 `.smart-health-card` with `shc2_sha256`
// ---------------------------------------------------------------------------

/** Computes the base64url-encoded SHA-256 binding value (`shc2_sha256`) for an inner card body. */
export async function computeShc2Binding(innerRawBody: Uint8Array): Promise<string> {
  return b64uEncode(await sha256(innerRawBody));
}

export interface SignShcMlDsa65Options {
  fhirBundle: any;
  iss: string;
  kid: string;
  privateKey: CryptoKey;
  /** Optional base64url SHA-256 of the compact card's inner rawBody (binds SHC to QR card). */
  shc2Sha256?: string;
  /** Optional not-before Unix timestamp in seconds (defaults to current time). */
  nbf?: number;
  /** Optional VC type list (defaults to `["https://smarthealth.cards#health-card"]`). */
  vcTypes?: string[];
}

/**
 * Signs a SMART Health Card vNext compact JWS with ML-DSA-65:
 * Header: `{ alg: "ML-DSA-65", typ: "shc+jwt", zip: "DEF", kid }`
 * Payload: `{ iss, nbf, shc2_sha256?, vc: { type, credentialSubject: { fhirVersion: "4.0.1", fhirBundle } } }`
 */
export async function signShcMlDsa65(opts: SignShcMlDsa65Options): Promise<string> {
  const header = { alg: "ML-DSA-65", typ: "shc+jwt", zip: "DEF", kid: opts.kid };
  const payload: Record<string, any> = {
    iss: opts.iss,
    nbf: opts.nbf ?? Math.floor(Date.now() / 1000),
    vc: {
      type: opts.vcTypes ?? ["https://smarthealth.cards#health-card"],
      credentialSubject: {
        fhirVersion: "4.0.1",
        fhirBundle: opts.fhirBundle,
      },
    },
  };
  if (opts.shc2Sha256) {
    payload.shc2_sha256 = opts.shc2Sha256;
  }

  const headerB64u = b64uEncode(enc.encode(JSON.stringify(header)));
  const deflatedPayload = await deflateRaw(enc.encode(JSON.stringify(payload)));
  const payloadB64u = b64uEncode(deflatedPayload);
  const signingInput = enc.encode(`${headerB64u}.${payloadB64u}`);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ML-DSA-65" }, opts.privateKey, signingInput));
  return `${headerB64u}.${payloadB64u}.${b64uEncode(sig)}`;
}

export interface VerifyShcMlDsa65Options {
  fetchFn?: typeof fetch;
  jwks?: Jwks;
  /** Expected `shc2_sha256` base64url SHA-256 string. */
  expectedShc2Sha256?: string;
  /** Alternative to `expectedShc2Sha256`: raw inner card body bytes to hash and compare. */
  innerRawBody?: Uint8Array;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
}

export interface ShcVerifyResult {
  valid: boolean;
  iss?: string;
  kid?: string;
  alg?: string;
  nbf?: number;
  shc2Sha256?: string;
  shc2Bound: boolean;
  bundle?: any;
  reason?: string;
}

/**
 * Verifies a SMART Health Card vNext ML-DSA-65 compact JWS, and optionally checks
 * that its `shc2_sha256` claim matches the offline dense QR card's `innerRawBody`.
 */
export async function verifyShcMlDsa65(
  jws: string,
  opts: VerifyShcMlDsa65Options = {},
): Promise<ShcVerifyResult> {
  const parts = jws.trim().split(".");
  if (parts.length !== 3) {
    return { valid: false, shc2Bound: false, reason: "malformed SHC JWS" };
  }
  const [headerB64u, payloadB64u, sigB64u] = parts as [string, string, string];

  let header: Record<string, any>;
  let payload: Record<string, any>;
  let sig: Uint8Array;
  try {
    header = JSON.parse(dec.decode(b64uDecode(headerB64u)));
    const payloadRaw = b64uDecode(payloadB64u);
    const payloadBytes = header.zip === "DEF" ? await inflateRaw(payloadRaw) : payloadRaw;
    payload = JSON.parse(dec.decode(payloadBytes));
    sig = b64uDecode(sigB64u);
  } catch (e) {
    return { valid: false, shc2Bound: false, reason: `failed to decode SHC JWS: ${(e as Error).message}` };
  }

  const alg = typeof header.alg === "string" ? header.alg : undefined;
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  const iss = typeof payload.iss === "string" ? payload.iss : undefined;
  const nbf = typeof payload.nbf === "number" ? payload.nbf : undefined;
  const shc2Sha256 = typeof payload.shc2_sha256 === "string" ? payload.shc2_sha256 : undefined;
  const bundle = payload?.vc?.credentialSubject?.fhirBundle;

  if (alg !== "ML-DSA-65") {
    return { valid: false, iss, kid, alg, nbf, shc2Sha256, shc2Bound: false, reason: `unsupported alg: ${String(alg)}` };
  }
  if (!iss) {
    return { valid: false, kid, alg, nbf, shc2Sha256, shc2Bound: false, reason: "SHC payload missing iss" };
  }

  let jwks = opts.jwks;
  if (!jwks) {
    try {
      jwks = await fetchJwks(iss, opts.fetchFn);
    } catch (e) {
      return { valid: false, iss, kid, alg, nbf, shc2Sha256, shc2Bound: false, reason: (e as Error).message };
    }
  }

  const jwk = findJwkByKid(jwks, kid, "ML-DSA-65");
  if (!jwk) {
    return { valid: false, iss, kid, alg, nbf, shc2Sha256, shc2Bound: false, reason: "no matching ML-DSA-65 key in JWKS" };
  }

  const pubBytes = akpPubKeyFromJwk(jwk);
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
      iss,
      kid,
      alg,
      nbf,
      shc2Sha256,
      shc2Bound: false,
      reason: "SHC ML-DSA-65 signature verification failed",
    };
  }

  const expected =
    opts.expectedShc2Sha256 ??
    (opts.innerRawBody ? await computeShc2Binding(opts.innerRawBody) : undefined);

  if (expected !== undefined) {
    const bound = shc2Sha256 === expected;
    if (!bound) {
      return {
        valid: false,
        iss,
        kid,
        alg,
        nbf,
        shc2Sha256,
        shc2Bound: false,
        bundle,
        reason: "shc2_sha256 does not match the offline card",
      };
    }
    return { valid: true, iss, kid, alg, nbf, shc2Sha256, shc2Bound: true, bundle };
  }

  return {
    valid: true,
    iss,
    kid,
    alg,
    nbf,
    shc2Sha256,
    shc2Bound: Boolean(shc2Sha256),
    bundle,
  };
}
