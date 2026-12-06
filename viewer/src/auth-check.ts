/**
 * auth-check.ts — D1–D3 authentication verification, trust-state classification,
 * envelope validation, and policy-pinned verifier WASM loading via `WasmModuleCache`.
 */
import {
  AUTH_ALG,
  authAlgName,
  BIND_NONE,
  BIND_TO_CARD,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SIGNED,
  isPostQuantumAlg,
  parseEnvelope,
  type ParsedEnvelope,
} from "../../src/card.ts";
import { hex } from "../../src/host.ts";
import {
  computeSaltedCardHash,
  DEFAULT_ALLOWED_BUCKET_ALGS,
  DEFAULT_ALLOWED_INLINE_ALGS,
  DEFAULT_ALLOWED_LINKED_ALGS,
  DEFAULT_HASH_BUCKET_PREFIX_LEN,
  normalizeIssUrl,
  verifyCardInline,
  verifyCardOnlineHashBucket,
  type HashBucketPayload,
  type HashBucketVerifyStatus,
  type InlineVerifyStatus,
  type Jwks,
} from "../../src/auth.ts";
import { b64uDecode } from "../../src/shl.ts";
import { WasmModuleCache, type VerifiedWasmSource } from "../../src/wasm-loader.ts";
import {
  ML_DSA_65_PK_BYTES,
  ML_DSA_65_SIG_BYTES,
  ML_DSA_65_WASM_SHA256,
  verifyMlDsa65Native,
} from "../../verify/verifier.ts";

export {
  DEFAULT_ALLOWED_BUCKET_ALGS,
  DEFAULT_ALLOWED_INLINE_ALGS,
  DEFAULT_ALLOWED_LINKED_ALGS,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SIGNED,
  BIND_NONE,
  BIND_TO_CARD,
};

export type VerifyEngine = "Native WebCrypto" | "Policy-Pinned 14 KB WASM";

export type TrustLevel = "positive" | "neutral" | "caution" | "loud";

export const ES384_VERIFIED_DETAIL =
  "Verified offline with ECDSA P-384 / SHA-384 (alg_id = 4, 96 B signature). Classical transitional algorithm for offline QR cards — not quantum-resistant.";

export const ML_DSA_65_VERIFIED_DETAIL =
  "Verified offline with FIPS 204 ML-DSA-65 (alg_id = 1, 3,309 B signature). Post-quantum signature algorithm.";

/** The message for a card whose 2-byte check fails: cut short or changed on the way (D3 refusal). */
export const CHECK_FAILED =
  "This code or link is incomplete or was changed on the way, so it cannot be opened. Scan the code again, or copy the whole link again.";

/** Formats an issuer identifier cleanly for D2 UI labels (strips leading `https://` and trailing `/`; never strips `http://`). */
export function displayIssuer(iss: string): string {
  return iss.trim().replace(/^https:\/\//i, "").replace(/\/+$/, "");
}

export interface SignedEnvelopeMeta {
  iss: string;
  issuer: string;
  kid?: string;
  kidPrefixHex: string;
  keyRefKind: "iss-kid" | "key-hint";
  bindKind: typeof BIND_NONE | typeof BIND_TO_CARD;
  bindsSha256Hex?: string;
  alg: string;
  algId: number;
  algName: string;
  postQuantum: boolean;
  detail?: string;
  sigBytes: number;
  sigHexPreview: string;
  sigInputBytes: number;
  innerBodyBytes: number;
  envelopeTag: typeof ENVELOPE_SIGNED;
}

export interface HashListedEnvelopeMeta {
  iss: string;
  issuer: string;
  kid?: string;
  algName: string;
  postQuantum: boolean;
  saltHex: string;
  prefix: string;
  hashHex: string;
  bucketUrl: string;
  bucketJwsHeader?: Record<string, unknown>;
  bucketPayload?: HashBucketPayload;
  bucketSigBytes?: number;
  localDemoBucket?: boolean;
  envelopeTag: typeof ENVELOPE_HASH_LISTED;
}

export type HashListedAuthStatus =
  | ({
      kind: "hash-listed-ok";
      trustLevel: "positive";
      loud: false;
      label: string;
      status: "ok";
      engine: VerifyEngine;
    } & HashListedEnvelopeMeta)
  | ({
      kind: "hash-listed-offline";
      trustLevel: "caution";
      loud: false;
      label: string;
      status: "unreachable";
      reason: string;
    } & HashListedEnvelopeMeta)
  | ({
      kind: "hash-listed-unchecked";
      trustLevel: "caution";
      loud: false;
      label: string;
      status: "unsupported-alg";
      engine?: VerifyEngine;
      reason: string;
    } & HashListedEnvelopeMeta)
  | ({
      kind: "hash-listed-failed";
      trustLevel: "loud";
      loud: true;
      label: string;
      status: Exclude<HashBucketVerifyStatus, "ok" | "unreachable" | "revoked" | "unsupported-alg">;
      expired?: boolean;
      engine?: VerifyEngine;
      reason: string;
    } & HashListedEnvelopeMeta)
  | ({
      kind: "hash-listed-revoked";
      trustLevel: "loud";
      loud: true;
      label: string;
      status: "revoked";
      revoked: true;
      engine?: VerifyEngine;
      reason: string;
    } & HashListedEnvelopeMeta);

export type SignedAuthStatus =
  | ({
      kind: "signed-ok";
      trustLevel: "positive";
      loud: false;
      label: string;
      status: "ok";
      engine: VerifyEngine;
    } & SignedEnvelopeMeta)
  | ({
      kind: "signed-invalid";
      trustLevel: "loud";
      loud: true;
      label: string;
      status: "bad-sig";
      engine?: VerifyEngine;
      reason: string;
    } & SignedEnvelopeMeta)
  | ({
      kind: "signed-unchecked";
      trustLevel: "caution";
      loud: false;
      label: string;
      status: Exclude<InlineVerifyStatus, "ok" | "bad-sig" | "unbound">;
      engine?: VerifyEngine;
      reason: string;
    } & SignedEnvelopeMeta);

export type AuthStatus =
  | {
      kind: "unsigned";
      trustLevel: "neutral";
      loud: false;
      label: string;
      algName?: undefined;
      postQuantum?: undefined;
      detail?: undefined;
    }
  | SignedAuthStatus
  | HashListedAuthStatus;

/** Alias for `AuthStatus`. */
export type CardAuth = AuthStatus;

export const UNSIGNED_AUTH: AuthStatus = {
  kind: "unsigned",
  trustLevel: "neutral",
  loud: false,
  label: "Unsigned. No issuer has vouched for this card.",
};

/** Inspection metadata for a linked `application/shc2` card carrying an inline signature. */
export interface RemoteShc2Info {
  valid: boolean;
  /** Structured status from `verifyCardInline` (D2), including `"unbound"`. */
  status: InlineVerifyStatus;
  /** True when the cryptographic signature verified (even if `binds_sha256` mismatched). */
  sigValid: boolean;
  algId: number;
  algName: string;
  postQuantum: boolean;
  keyRefKind: "iss-kid" | "key-hint";
  kidPrefixHex: string;
  bindKind: typeof BIND_NONE | typeof BIND_TO_CARD;
  sigBytes: number;
  sigHexPreview: string;
  sigInputBytes: number;
  innerBodyBytes: number;
  cardBytes: number;
  bindsSha256Hex?: string;
  expectedBindsSha256Hex?: string;
  previewBound?: boolean;
  issuer?: string;
  kid?: string;
  engine: VerifyEngine | null;
  reason?: string;
}

export type LinkedTrustKind =
  | "linked-signed-bound"
  | "linked-signed-unbound"
  | "linked-signed-invalid"
  | "linked-signed-unchecked"
  | "linked-hash-listed-ok"
  | "linked-hash-listed-offline"
  | "linked-hash-listed-unchecked"
  | "linked-hash-listed-failed"
  | "linked-hash-listed-revoked"
  | "linked-unsigned";

export interface LinkedTrustStatus {
  kind: LinkedTrustKind;
  trustLevel: TrustLevel;
  loud: boolean;
  label: string;
  algName?: string;
  postQuantum?: boolean;
  detail?: string;
  issuer?: string;
  reason?: string;
}

/** A QR/link card that could not be opened (D3 refusal: damaged check, malformed wrapper, reserved tag, audit/limit failure). */
export class CardError extends Error {
  auth?: AuthStatus;
  refusal?: boolean;
  constructor(message: string, auth?: AuthStatus, refusal = false) {
    super(message);
    this.auth = auth;
    this.refusal = refusal;
  }
}

/** Parses raw card bytes with D3 refusal messages for damaged check, malformed wrapper, or reserved tags. */
export function parseEnvelopeChecked(bytes: Uint8Array): ParsedEnvelope {
  try {
    return parseEnvelope(bytes);
  } catch (e) {
    const m = (e as Error).message;
    if (/card check failed|card is too short/.test(m)) throw new CardError(CHECK_FAILED, undefined, true);
    if (/truncated codec reference/.test(m)) {
      throw new CardError("The card is empty: it does not even say which codec reads it.", undefined, true);
    }
    if (/truncated codec hash/.test(m)) {
      throw new CardError("The card names its codec by a hash, but the hash is cut off. The code is incomplete.", undefined, true);
    }
    if (
      /unsupported auth envelope|unsupported reserved key_ref|unsupported bind_kind|truncated .*auth|invalid auth|truncated key_ref|invalid key_ref|truncated bind_kind|truncated preview binding|truncated inline-sig|inline signature|truncated sig_len/.test(
        m,
      )
    ) {
      throw new CardError(`The card's authentication wrapper is damaged or uses a reserved/unsupported format (${m}).`, undefined, true);
    }
    throw new CardError("The card's codec reference is malformed; the code is damaged.", undefined, true);
  }
}

/* ---------- Lazy Policy-Pinned verify/ml-dsa-65.wasm Loader (WasmModuleCache) ---------- */

const VERIFIER_WASM_SOURCE: VerifiedWasmSource = {
  url: "../verify/ml-dsa-65.wasm",
  sha256: ML_DSA_65_WASM_SHA256,
  label: "verify/ml-dsa-65.wasm",
  localPath: "verify/ml-dsa-65.wasm",
  auditMode: "verifier",
};

const verifierWasmCache = new WasmModuleCache();

/** Clears the cached verifier WASM binary (for unit tests). */
export function clearVerifierWasmCache(): void {
  verifierWasmCache.clear();
}

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

let nativeMlDsa65Promise: Promise<boolean> | null = null;

/** Detects whether native WebCrypto ML-DSA-65 verification is supported in this runtime/context. */
export function hasNativeMlDsa65(): Promise<boolean> {
  return (nativeMlDsa65Promise ??= (async () => {
    if (typeof crypto === "undefined" || !crypto.subtle) return false;
    try {
      const res = await verifyMlDsa65Native(
        new Uint8Array(ML_DSA_65_PK_BYTES),
        new Uint8Array(1),
        new Uint8Array(ML_DSA_65_SIG_BYTES),
      );
      return res !== null;
    } catch {
      return false;
    }
  })());
}

/**
 * Lazily loads `verify/ml-dsa-65.wasm` through `WasmModuleCache`, verifying its SHA-256 digest
 * against `ML_DSA_65_WASM_SHA256` and running static `auditWasm(..., { mode: "verifier" })`.
 */
export function loadVerifierWasm(fetchFn?: typeof fetch): Promise<Uint8Array> {
  if (isBrowserHttp()) {
    return verifierWasmCache.getBytes(VERIFIER_WASM_SOURCE, fetchFn);
  }
  return verifierWasmCache.getBytes(VERIFIER_WASM_SOURCE);
}

export async function resolveVerifierConfig(opts?: {
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{ wasmBytes?: Uint8Array; engine: VerifyEngine }> {
  const nativeOk = !opts?.forceWasm && (await hasNativeMlDsa65());
  if (nativeOk) {
    return { wasmBytes: opts?.wasmBytes, engine: "Native WebCrypto" };
  }
  const wasmBytes = opts?.wasmBytes ?? (await loadVerifierWasm(opts?.fetchFn));
  return { wasmBytes, engine: "Policy-Pinned 14 KB WASM" };
}

/* ---------- Cryptographic Inspection & D1/D2 Check Helpers ---------- */

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function signedVerifiedDetail(algId: number, algName: string, postQuantum: boolean): string {
  if (algId === AUTH_ALG.ES384) return ES384_VERIFIED_DETAIL;
  if (algId === AUTH_ALG.ML_DSA_65) return ML_DSA_65_VERIFIED_DETAIL;
  return postQuantum
    ? `Verified offline with ${algName} (alg_id = ${algId}). Post-quantum signature algorithm.`
    : `Verified offline with ${algName} (alg_id = ${algId}). Classical signature algorithm — not quantum-resistant.`;
}

export function formatSignedOkLabel(opts: {
  keyRefKind: "iss-kid" | "key-hint";
  issLabel: string;
  algName: string;
  postQuantum: boolean;
  bound?: boolean;
}): string {
  if (opts.bound) {
    return opts.postQuantum
      ? `Signed by ${opts.issLabel} and bound to this card`
      : `Signed by ${opts.issLabel} and bound to this card (${opts.algName} · classical transitional)`;
  }
  if (opts.keyRefKind === "iss-kid") {
    return opts.postQuantum
      ? `Signed by ${opts.issLabel}`
      : `Signed by ${opts.issLabel} (${opts.algName} · classical transitional)`;
  }
  return opts.postQuantum ? "Signed card" : `Signed card (${opts.algName} · classical transitional)`;
}

export function sigHexPreview(sig: Uint8Array, previewBytes = 24): string {
  if (sig.length <= previewBytes) return hex(sig);
  return `${hex(sig.subarray(0, previewBytes))}…`;
}

function decodeB64uJson(part: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(utf8Decoder.decode(b64uDecode(part)));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function inspectBucketJwsText(bucketText: string): {
  header?: Record<string, unknown>;
  payload?: HashBucketPayload;
  sigBytes?: number;
} {
  try {
    const trimmed = bucketText.trim();
    let jws: string | undefined;
    if (trimmed.startsWith("{")) {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.jws === "string") jws = parsed.jws;
    } else {
      jws = trimmed;
    }
    if (!jws) return {};
    const parts = jws.split(".");
    if (parts.length !== 3) return {};
    const header = decodeB64uJson(parts[0]!);
    const payload = decodeB64uJson(parts[1]!) as HashBucketPayload | undefined;
    const sigBytes = b64uDecode(parts[2]!).length;
    return { header, payload, sigBytes };
  } catch {
    return {};
  }
}

export interface InlineCheckOptions {
  fetchFn: typeof fetch;
  jwks?: Jwks;
  jwksIssuer?: string;
  publicKeyBytes?: Uint8Array;
  allowedAlgs?: readonly number[];
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
}

/**
 * Verifies a top-level `ENVELOPE_SIGNED` card (D1/D2), ALWAYS running before codec decode.
 */
export async function checkInlineSignedEnvelope(
  envelope: ParsedEnvelope,
  opts: InlineCheckOptions,
): Promise<SignedAuthStatus> {
  if (envelope.auth.kind !== "inline-sig") {
    throw new Error(`expected inline-sig envelope, got ${envelope.auth.kind}`);
  }
  const inlineAuth = envelope.auth;
  const algName = authAlgName(inlineAuth.algId);
  const postQuantum = isPostQuantumAlg(inlineAuth.algId);
  const kidPrefixHex =
    inlineAuth.keyRef.kind === "iss-kid"
      ? hex(inlineAuth.keyRef.kidPrefix)
      : hex(inlineAuth.keyRef.hint);
  const defaultIss = inlineAuth.keyRef.kind === "iss-kid" ? inlineAuth.keyRef.iss : "unknown issuer";
  const bindKind = inlineAuth.bindsSha256 ? BIND_TO_CARD : BIND_NONE;
  const bindsSha256Hex = inlineAuth.bindsSha256 ? hex(inlineAuth.bindsSha256) : undefined;
  const inlineBase: SignedEnvelopeMeta = {
    envelopeTag: ENVELOPE_SIGNED,
    iss: defaultIss,
    issuer: defaultIss,
    kidPrefixHex,
    keyRefKind: inlineAuth.keyRef.kind,
    bindKind,
    ...(bindsSha256Hex ? { bindsSha256Hex } : {}),
    alg: algName,
    algId: inlineAuth.algId,
    algName,
    postQuantum,
    sigBytes: inlineAuth.sig.length,
    sigHexPreview: sigHexPreview(inlineAuth.sig, 24),
    sigInputBytes: inlineAuth.sigInput.length,
    innerBodyBytes: envelope.inner.rawBody.length,
  };

  const allowedAlgs = opts.allowedAlgs ?? DEFAULT_ALLOWED_INLINE_ALGS;
  const isSupportedAndAllowed =
    (inlineAuth.algId === AUTH_ALG.ML_DSA_65 || inlineAuth.algId === AUTH_ALG.ES384) &&
    allowedAlgs.includes(inlineAuth.algId);

  let verCfg: { wasmBytes?: Uint8Array; engine?: VerifyEngine } | null = null;
  let initErr: string | null = null;
  if (!isSupportedAndAllowed) {
    verCfg = {};
  } else if (inlineAuth.algId === AUTH_ALG.ES384) {
    verCfg = { engine: "Native WebCrypto" };
  } else {
    try {
      verCfg = await resolveVerifierConfig({
        wasmBytes: opts.wasmBytes,
        forceWasm: opts.forceWasm,
        fetchFn: opts.fetchFn,
      });
    } catch (e) {
      initErr = (e as Error).message;
    }
  }

  if (!verCfg) {
    return {
      kind: "signed-unchecked",
      trustLevel: "caution",
      loud: false,
      label: "Signed, but the signature could not be checked.",
      status: "unreachable",
      ...inlineBase,
      reason: initErr ?? "Signature verifier could not initialize",
    };
  }

  let res;
  try {
    res = await verifyCardInline(envelope, {
      fetchFn: opts.fetchFn,
      jwks: opts.jwks,
      jwksIssuer: opts.jwksIssuer,
      publicKeyBytes: opts.publicKeyBytes,
      allowedAlgs,
      wasmBytes: verCfg.wasmBytes,
      forceWasm: opts.forceWasm,
    });
  } catch (e) {
    res = {
      valid: false,
      status: "unreachable" as const,
      sigValid: false,
      algId: inlineAuth.algId,
      algName,
      postQuantum,
      iss: defaultIss,
      kid: undefined,
      reason: (e as Error).message,
    };
  }

  const resolvedIss = res.iss ?? defaultIss;
  const resolvedIssLabel = displayIssuer(resolvedIss);
  const resolvedAlgName = res.algName ?? algName;
  const resolvedPq = res.postQuantum ?? postQuantum;

  if (res.status === "ok" && res.valid) {
    return {
      kind: "signed-ok",
      trustLevel: "positive",
      loud: false,
      label: formatSignedOkLabel({
        keyRefKind: inlineAuth.keyRef.kind,
        issLabel: resolvedIssLabel,
        algName: resolvedAlgName,
        postQuantum: resolvedPq,
      }),
      status: "ok",
      ...inlineBase,
      alg: resolvedAlgName,
      algName: resolvedAlgName,
      postQuantum: resolvedPq,
      detail: signedVerifiedDetail(inlineAuth.algId, resolvedAlgName, resolvedPq),
      iss: resolvedIss,
      issuer: resolvedIss,
      kid: res.kid,
      engine: verCfg.engine!,
    };
  }

  if (res.status === "bad-sig") {
    return {
      kind: "signed-invalid",
      trustLevel: "loud",
      loud: true,
      label: "Signature does not match. This card may have been altered or forged.",
      status: "bad-sig",
      ...inlineBase,
      alg: resolvedAlgName,
      algName: resolvedAlgName,
      postQuantum: resolvedPq,
      iss: resolvedIss,
      issuer: resolvedIss,
      kid: res.kid,
      ...(verCfg.engine ? { engine: verCfg.engine } : {}),
      reason: res.reason ?? "Signature does not match",
    };
  }

  const uncheckedStatus: Exclude<InlineVerifyStatus, "ok" | "bad-sig" | "unbound"> =
    res.status === "unsupported-alg"
      ? "unsupported-alg"
      : res.status === "unreachable"
        ? "unreachable"
        : "key-not-found";

  return {
    kind: "signed-unchecked",
    trustLevel: "caution",
    loud: false,
    label: "Signed, but the signature could not be checked.",
    status: uncheckedStatus,
    ...inlineBase,
    alg: resolvedAlgName,
    algName: resolvedAlgName,
    postQuantum: resolvedPq,
    iss: resolvedIss,
    issuer: resolvedIss,
    kid: res.kid,
    ...(verCfg.engine ? { engine: verCfg.engine } : {}),
    reason: res.reason ?? "Signature could not be checked",
  };
}

export interface LinkedInlineCheckOptions {
  fetchFn: typeof fetch;
  jwks?: Jwks;
  jwksIssuer?: string;
  allowedLinkedAlgs?: readonly number[];
  expectedBindsBytes?: Uint8Array;
  expectedBindsSha256Hex?: string;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
}

/**
 * Verifies a linked `application/shc2` card carrying an inline signature (`ENVELOPE_SIGNED`)
 * and checks its `binds_sha256` binding against the scanned card before codec decode (D1/D2).
 */
export async function checkLinkedInlineEnvelope(
  envelope: ParsedEnvelope,
  cardBytesLen: number,
  opts: LinkedInlineCheckOptions,
): Promise<{
  trust: LinkedTrustStatus;
  remoteShc2: RemoteShc2Info;
  verifiedShc2: RemoteShc2Info | null;
  engine: VerifyEngine | null;
}> {
  if (envelope.auth.kind !== "inline-sig") {
    throw new Error(`expected inline-sig envelope, got ${envelope.auth.kind}`);
  }
  const inlineAuth = envelope.auth;
  const algName = authAlgName(inlineAuth.algId);
  const postQuantum = isPostQuantumAlg(inlineAuth.algId);
  const kidPrefixHex =
    inlineAuth.keyRef.kind === "iss-kid"
      ? hex(inlineAuth.keyRef.kidPrefix)
      : hex(inlineAuth.keyRef.hint);
  const defaultIssuer = inlineAuth.keyRef.kind === "iss-kid" ? inlineAuth.keyRef.iss : undefined;
  const bindKind: typeof BIND_NONE | typeof BIND_TO_CARD = inlineAuth.bindsSha256 ? BIND_TO_CARD : BIND_NONE;
  const bindsSha256Hex = inlineAuth.bindsSha256 ? hex(inlineAuth.bindsSha256) : undefined;

  const baseInfo = {
    algId: inlineAuth.algId,
    algName,
    postQuantum,
    keyRefKind: inlineAuth.keyRef.kind,
    kidPrefixHex,
    bindKind,
    sigBytes: inlineAuth.sig.length,
    sigHexPreview: sigHexPreview(inlineAuth.sig, 24),
    sigInputBytes: inlineAuth.sigInput.length,
    innerBodyBytes: envelope.inner.rawBody.length,
    cardBytes: cardBytesLen,
    ...(bindsSha256Hex ? { bindsSha256Hex } : {}),
    ...(opts.expectedBindsSha256Hex ? { expectedBindsSha256Hex: opts.expectedBindsSha256Hex } : {}),
    issuer: defaultIssuer,
  };

  const allowedLinkedAlgs = opts.allowedLinkedAlgs ?? DEFAULT_ALLOWED_LINKED_ALGS;
  const isSupportedAndAllowed =
    (inlineAuth.algId === AUTH_ALG.ML_DSA_65 || inlineAuth.algId === AUTH_ALG.ES384) &&
    allowedLinkedAlgs.includes(inlineAuth.algId);

  let verCfg: { wasmBytes?: Uint8Array; engine?: VerifyEngine } | null = null;
  let engine: VerifyEngine | null = null;
  let initErr: string | null = null;

  if (!isSupportedAndAllowed) {
    verCfg = {};
    engine = null;
  } else if (inlineAuth.algId === AUTH_ALG.ES384) {
    verCfg = { engine: "Native WebCrypto" };
    engine = "Native WebCrypto";
  } else {
    try {
      const resolvedCfg = await resolveVerifierConfig({
        wasmBytes: opts.wasmBytes,
        forceWasm: opts.forceWasm,
        fetchFn: opts.fetchFn,
      });
      verCfg = resolvedCfg;
      engine = resolvedCfg.engine;
    } catch (e) {
      initErr = (e as Error).message;
    }
  }

  if (!verCfg) {
    const reason = `Signature verifier could not initialize: ${initErr ?? "unknown error"}`;
    const remoteShc2: RemoteShc2Info = {
      ...baseInfo,
      valid: false,
      status: "unreachable",
      sigValid: false,
      engine: null,
      reason,
    };
    const trust: LinkedTrustStatus = {
      kind: "linked-signed-unchecked",
      trustLevel: "caution",
      loud: false,
      label: "Signed, but the signature could not be checked.",
      algName,
      postQuantum,
      issuer: defaultIssuer,
      reason,
    };
    return { trust, remoteShc2, verifiedShc2: null, engine: null };
  }

  let verRes;
  try {
    verRes = await verifyCardInline(envelope, {
      fetchFn: opts.fetchFn,
      jwks: opts.jwks,
      jwksIssuer: opts.jwksIssuer,
      allowedAlgs: allowedLinkedAlgs,
      expectedBindsSha256: opts.expectedBindsBytes,
      wasmBytes: verCfg.wasmBytes,
      forceWasm: opts.forceWasm,
    });
  } catch (e) {
    verRes = {
      valid: false,
      status: "unreachable" as const,
      sigValid: false,
      algId: inlineAuth.algId,
      algName,
      postQuantum,
      iss: defaultIssuer,
      kid: undefined,
      bindsSha256Hex,
      expectedBindsSha256Hex: opts.expectedBindsSha256Hex,
      previewBound: opts.expectedBindsBytes ? false : undefined,
      reason: (e as Error).message,
    };
  }

  const resolvedIss = verRes.iss ?? defaultIssuer ?? "unknown issuer";
  const issLabel = displayIssuer(resolvedIss);
  const resolvedAlgName = verRes.algName ?? algName;
  const resolvedPq = verRes.postQuantum ?? postQuantum;
  const isBound = verRes.previewBound === true;
  const remoteStatus: InlineVerifyStatus = verRes.sigValid && !isBound ? "unbound" : verRes.status;

  const remoteShc2: RemoteShc2Info = {
    ...baseInfo,
    algName: resolvedAlgName,
    postQuantum: resolvedPq,
    valid: verRes.valid && isBound,
    status: remoteStatus,
    sigValid: verRes.sigValid,
    issuer: verRes.iss ?? defaultIssuer,
    kid: verRes.kid,
    bindsSha256Hex: verRes.bindsSha256Hex ?? bindsSha256Hex,
    expectedBindsSha256Hex: verRes.expectedBindsSha256Hex ?? opts.expectedBindsSha256Hex,
    previewBound: verRes.previewBound ?? false,
    engine,
    ...(verRes.reason ? { reason: verRes.reason } : {}),
  };

  if (verRes.sigValid && isBound) {
    return {
      remoteShc2,
      verifiedShc2: remoteShc2,
      engine,
      trust: {
        kind: "linked-signed-bound",
        trustLevel: "positive",
        loud: false,
        label: formatSignedOkLabel({
          keyRefKind: inlineAuth.keyRef.kind,
          issLabel,
          algName: resolvedAlgName,
          postQuantum: resolvedPq,
          bound: true,
        }),
        algName: resolvedAlgName,
        postQuantum: resolvedPq,
        detail: signedVerifiedDetail(inlineAuth.algId, resolvedAlgName, resolvedPq),
        issuer: resolvedIss,
      },
    };
  }

  if (verRes.sigValid) {
    return {
      remoteShc2,
      verifiedShc2: null,
      engine,
      trust: {
        kind: "linked-signed-unbound",
        trustLevel: "loud",
        loud: true,
        label: `Signed by ${issLabel}, but not issued for this card`,
        algName: resolvedAlgName,
        postQuantum: resolvedPq,
        issuer: resolvedIss,
        reason:
          verRes.reason ??
          "Linked card signature is valid, but it is not bound to this card",
      },
    };
  }

  if (verRes.status === "bad-sig") {
    return {
      remoteShc2,
      verifiedShc2: null,
      engine,
      trust: {
        kind: "linked-signed-invalid",
        trustLevel: "loud",
        loud: true,
        label: "Signature does not match. This card may have been altered or forged.",
        algName: resolvedAlgName,
        postQuantum: resolvedPq,
        issuer: resolvedIss,
        reason: verRes.reason ?? "Signature does not match",
      },
    };
  }

  return {
    remoteShc2,
    verifiedShc2: null,
    engine,
    trust: {
      kind: "linked-signed-unchecked",
      trustLevel: "caution",
      loud: false,
      label: "Signed, but the signature could not be checked.",
      algName: resolvedAlgName,
      postQuantum: resolvedPq,
      issuer: resolvedIss,
      reason: verRes.reason ?? "Signature could not be checked",
    },
  };
}

export interface HashListCheckOptions {
  fetchFn: typeof fetch;
  jwks?: Jwks;
  jwksIssuer?: string;
  allowedBucketAlgs?: readonly string[];
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
}

/**
 * Shared hash-list checker (D1/D2) used for BOTH scanned hash-listed cards AND
 * hash-listed `application/shc2` linked records. Always runs BEFORE codec WASM decode.
 */
export async function checkHashListedEnvelope(
  envelope: ParsedEnvelope,
  opts: HashListCheckOptions,
): Promise<HashListedAuthStatus> {
  if (envelope.auth.kind !== "hash-bucket") {
    throw new Error(`expected hash-bucket envelope, got ${envelope.auth.kind}`);
  }
  const { iss, salt } = envelope.auth;
  const saltHex = hex(salt);
  const expectedHashHex = hex(await computeSaltedCardHash(salt, envelope.inner.rawBody));
  const expectedPrefix = expectedHashHex.slice(0, DEFAULT_HASH_BUCKET_PREFIX_LEN);
  const baseIssUrl = normalizeIssUrl(iss);
  const issLabel = displayIssuer(iss);
  const allowedBucketAlgs = opts.allowedBucketAlgs ?? DEFAULT_ALLOWED_BUCKET_ALGS;

  let usedLocalDemoBucket = false;
  let capturedBucketUrl: string | undefined;
  let capturedBucketJwsHeader: Record<string, unknown> | undefined;
  let capturedBucketPayload: HashBucketPayload | undefined;
  let capturedBucketSigBytes: number | undefined;

  const trackingFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const r = await opts.fetchFn(input, init);
    if (r.headers?.get("X-SHC2-Demo-Bucket") === "localStorage") {
      usedLocalDemoBucket = true;
    }
    if (/\/\.well-known\/shc2-hashes\/[0-9a-fA-F]{2,4}\.json(?:\?|$)/.test(urlStr)) {
      if (r.ok && typeof r.clone === "function") {
        try {
          const bodyText = await r.clone().text();
          const parsed = inspectBucketJwsText(bodyText);
          capturedBucketUrl = urlStr;
          if (parsed.header) capturedBucketJwsHeader = parsed.header;
          if (parsed.payload) capturedBucketPayload = parsed.payload;
          if (parsed.sigBytes !== undefined) capturedBucketSigBytes = parsed.sigBytes;
        } catch {
          // Keep verification path unaffected if inspection clone fails
        }
      }
    }
    return r;
  }) as typeof fetch;

  let verCfg: { wasmBytes?: Uint8Array; engine?: VerifyEngine };
  if (!allowedBucketAlgs.includes("ML-DSA-65")) {
    verCfg = {};
  } else {
    try {
      verCfg = await resolveVerifierConfig({
        wasmBytes: opts.wasmBytes,
        forceWasm: opts.forceWasm,
        fetchFn: opts.fetchFn,
      });
    } catch (e) {
      return {
        kind: "hash-listed-offline",
        trustLevel: "caution",
        loud: false,
        label: `Could not reach issuer ${issLabel} to check this card.`,
        status: "unreachable",
        envelopeTag: ENVELOPE_HASH_LISTED,
        iss,
        issuer: iss,
        algName: "ML-DSA-65",
        postQuantum: true,
        saltHex,
        prefix: expectedPrefix,
        hashHex: expectedHashHex,
        bucketUrl: `${baseIssUrl}/.well-known/shc2-hashes/${expectedPrefix}.json`,
        reason: (e as Error).message,
      };
    }
  }

  let res;
  try {
    res = await verifyCardOnlineHashBucket(envelope, {
      fetchFn: trackingFetch,
      prefixLen: DEFAULT_HASH_BUCKET_PREFIX_LEN,
      jwks: opts.jwks,
      jwksIssuer: opts.jwksIssuer,
      allowedBucketAlgs,
      wasmBytes: verCfg.wasmBytes,
      forceWasm: opts.forceWasm,
    });
    // Optional fallback to 2-hex bucket layout if issuer returned HTTP 404 on 4-hex prefix
    if (res.status === "not-listed" && res.reason?.includes("HTTP 404")) {
      const fallback = await verifyCardOnlineHashBucket(envelope, {
        fetchFn: trackingFetch,
        prefixLen: 2,
        jwks: opts.jwks,
        jwksIssuer: opts.jwksIssuer,
        allowedBucketAlgs,
        wasmBytes: verCfg.wasmBytes,
        forceWasm: opts.forceWasm,
      });
      if (
        fallback.status !== "unreachable" &&
        !(fallback.status === "not-listed" && fallback.reason?.includes("HTTP 404"))
      ) {
        res = fallback;
      }
    }
  } catch (e) {
    return {
      kind: "hash-listed-offline",
      trustLevel: "caution",
      loud: false,
      label: `Could not reach issuer ${issLabel} to check this card.`,
      status: "unreachable",
      envelopeTag: ENVELOPE_HASH_LISTED,
      iss,
      issuer: iss,
      algName: "ML-DSA-65",
      postQuantum: true,
      saltHex,
      prefix: expectedPrefix,
      hashHex: expectedHashHex,
      bucketUrl: `${baseIssUrl}/.well-known/shc2-hashes/${expectedPrefix}.json`,
      reason: (e as Error).message,
    };
  }

  const finalPrefix = res.prefix || expectedPrefix;
  const finalHashHex = res.hashHex || expectedHashHex;
  const finalIssuer = res.iss ?? iss;
  const finalIssLabel = displayIssuer(finalIssuer);
  const bucketUrl = capturedBucketUrl ?? `${baseIssUrl}/.well-known/shc2-hashes/${finalPrefix}.json`;
  const bucketPayload = res.payload ?? capturedBucketPayload;
  const capturedAlg = typeof capturedBucketJwsHeader?.alg === "string" ? capturedBucketJwsHeader.alg : undefined;
  const algName = capturedAlg ?? "ML-DSA-65";
  const postQuantum = algName === "ML-DSA-65";

  const baseMeta: HashListedEnvelopeMeta = {
    envelopeTag: ENVELOPE_HASH_LISTED,
    iss: finalIssuer,
    issuer: finalIssuer,
    kid: res.kid,
    algName,
    postQuantum,
    saltHex,
    prefix: finalPrefix,
    hashHex: finalHashHex,
    bucketUrl,
    bucketJwsHeader: capturedBucketJwsHeader,
    bucketPayload,
    bucketSigBytes: capturedBucketSigBytes,
    ...(usedLocalDemoBucket ? { localDemoBucket: true } : {}),
  };

  if (res.status === "ok" && res.valid) {
    return {
      kind: "hash-listed-ok",
      trustLevel: "positive",
      loud: false,
      label: `Hash-listed by ${finalIssLabel}`,
      status: "ok",
      engine: verCfg.engine!,
      ...baseMeta,
    };
  }

  if (res.status === "unreachable") {
    return {
      kind: "hash-listed-offline",
      trustLevel: "caution",
      loud: false,
      label: `Could not reach issuer ${finalIssLabel} to check this card.`,
      status: "unreachable",
      reason: res.reason ?? `Could not reach issuer ${finalIssLabel}`,
      ...baseMeta,
    };
  }

  if (res.status === "unsupported-alg") {
    return {
      kind: "hash-listed-unchecked",
      trustLevel: "caution",
      loud: false,
      label: `Hash-listed by ${finalIssLabel}, but the bucket signature algorithm is not supported by this reader.`,
      status: "unsupported-alg",
      ...(verCfg.engine ? { engine: verCfg.engine } : {}),
      reason: res.reason ?? "Bucket signature algorithm is not supported by this reader",
      ...baseMeta,
    };
  }

  if (res.status === "revoked" || res.revoked) {
    return {
      kind: "hash-listed-revoked",
      trustLevel: "loud",
      loud: true,
      label: `Revoked by issuer ${finalIssLabel}`,
      status: "revoked",
      revoked: true,
      ...(verCfg.engine ? { engine: verCfg.engine } : {}),
      reason: res.reason ?? "Card hash has been revoked by issuer",
      ...baseMeta,
    };
  }

  return {
    kind: "hash-listed-failed",
    trustLevel: "loud",
    loud: true,
    label: `Issuer ${finalIssLabel} does not list this card`,
    status: res.status === "bad-list-sig" ? "bad-list-sig" : "not-listed",
    expired: res.expired,
    ...(verCfg.engine ? { engine: verCfg.engine } : {}),
    reason: res.reason ?? "Issuer does not list this card",
    ...baseMeta,
  };
}

/** Maps a linked card's `HashListedAuthStatus` into its `LinkedTrustStatus` (D2). */
export function hashListedToLinkedTrust(hashListAuth: HashListedAuthStatus): LinkedTrustStatus {
  if (hashListAuth.kind === "hash-listed-ok") {
    return {
      kind: "linked-hash-listed-ok",
      trustLevel: "positive",
      loud: false,
      label: hashListAuth.label,
      algName: hashListAuth.algName,
      postQuantum: hashListAuth.postQuantum,
      issuer: hashListAuth.issuer,
    };
  }
  if (hashListAuth.kind === "hash-listed-offline") {
    return {
      kind: "linked-hash-listed-offline",
      trustLevel: "caution",
      loud: false,
      label: hashListAuth.label,
      algName: hashListAuth.algName,
      postQuantum: hashListAuth.postQuantum,
      issuer: hashListAuth.issuer,
      reason: hashListAuth.reason,
    };
  }
  if (hashListAuth.kind === "hash-listed-unchecked") {
    return {
      kind: "linked-hash-listed-unchecked",
      trustLevel: "caution",
      loud: false,
      label: hashListAuth.label,
      algName: hashListAuth.algName,
      postQuantum: hashListAuth.postQuantum,
      issuer: hashListAuth.issuer,
      reason: hashListAuth.reason,
    };
  }
  if (hashListAuth.kind === "hash-listed-revoked") {
    return {
      kind: "linked-hash-listed-revoked",
      trustLevel: "loud",
      loud: true,
      label: hashListAuth.label,
      algName: hashListAuth.algName,
      postQuantum: hashListAuth.postQuantum,
      issuer: hashListAuth.issuer,
      reason: hashListAuth.reason,
    };
  }
  return {
    kind: "linked-hash-listed-failed",
    trustLevel: "loud",
    loud: true,
    label: hashListAuth.label,
    algName: hashListAuth.algName,
    postQuantum: hashListAuth.postQuantum,
    issuer: hashListAuth.issuer,
    reason: hashListAuth.reason,
  };
}
