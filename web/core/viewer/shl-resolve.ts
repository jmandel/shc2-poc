import { evidenceFetch } from "./evidence.ts";
/**
 * shl-resolve.ts — Embedded SMART Health Link manifest fetching, passcode handling,
 * AES-256-GCM decryption, linked `application/shc2` verification, and demo-origin-aware
 * `fetch` backed by `site/shared/demo-store.ts` (TTL-enforced buckets & local SHLs).
 */
import {
  createDemoFetch as createSharedDemoFetch,
  type CreateDemoFetchOptions,
} from "../../site/shared/demo-store.ts";
import { computePreviewBinding, type Jwks } from "../../../src/auth.ts";
import type { Card } from "../../../src/card.ts";
import { hex, LIMITS, type CodecRun, type EmbeddedLink } from "../../../src/host.ts";
import type { ResolvedMerkleObject } from "../../../src/merkle-store.ts";
import { resolveShl, type ShlResolution } from "../../../src/shl.ts";
import { DEMO_ISSUER_URL, DEMO_JWKS, DEMO_SHL_PATHS } from "./data.ts";
import {
  CardError,
  checkHashListedEnvelope,
  checkLinkedInlineEnvelope,
  hashListedToLinkedTrust,
  parseEnvelopeChecked,
  type HashListedAuthStatus,
  type LinkedTrustStatus,
  type RemoteShc2Info,
  type VerifyEngine,
} from "./auth-check.ts";
import { decodeInnerCard } from "./load.ts";

/* ---------- Demo-Origin-Aware Fetch (via site/shared/demo-store.ts) ---------- */

/**
 * Creates a demo-origin-aware `fetch` wrapper backed by `site/shared/demo-store.ts`:
 * - Enforces 2-hour `expiresAt` TTL on BOTH `shc2-demo-shl:*` AND `shc2-demo-bucket:*`.
 * - Rejects protocol-relative / cross-origin URL escapes.
 * - Falls back to embedded `DEMO_JWKS` for `.well-known/jwks.json`.
 *
 * Accepts either a bare `baseFetch` function (for call-site convenience) or a full
 * `CreateDemoFetchOptions` object.
 */
export function createDemoFetch(
  baseFetchOrOpts: typeof fetch | CreateDemoFetchOptions = fetch,
): typeof fetch {
  if (typeof baseFetchOrOpts === "function") {
    return createSharedDemoFetch({
      baseFetch: baseFetchOrOpts,
      demoJwks: DEMO_JWKS,
      demoIssuerUrl: DEMO_ISSUER_URL,
    });
  }
  return createSharedDemoFetch({
    demoJwks: DEMO_JWKS,
    demoIssuerUrl: DEMO_ISSUER_URL,
    ...baseFetchOrOpts,
  });
}

export const demoFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  createDemoFetch(fetch)(input, init)) as typeof fetch;

/* ---------- SHL Passcode & Placeholder Helpers ---------- */

const LIVE_DEMO_SHL_PATHS = new Set(DEMO_SHL_PATHS);

/**
 * Reads an optional SHL passcode from a text/password input without trimming whitespace
 * (passcodes are exact strings and may legitimately contain leading/trailing spaces).
 */
export function readShlPasscode(input: { value: string } | null | undefined): string | undefined {
  return input?.value ? input.value : undefined;
}

/** Returns true when a SMART Health Link URL is a synthetic example placeholder rather than a live link. */
export function isSyntheticPlaceholderShlink(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (/(^|\.)(example\.(com|net|org)|invalid|test)$/i.test(u.hostname)) return true;
    const rel = u.pathname.replace(/^\/+/, "");
    if (rel.startsWith("demo-shl/") && !rel.startsWith("demo-shl/local-") && !LIVE_DEMO_SHL_PATHS.has(rel)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/* ---------- Linked Record Resolution & Verification (D1–D3) ---------- */

export interface MerkleDecodeTelemetry {
  manifestHash: string | null;
  manifestId: string | null;
  hashModeName: string;
  cacheHits: number;
  networkFetches: number;
  bytesFetched: number;
  totalBytesResolved: number;
  objectCount: number;
  verified: true;
  milliseconds: number;
  resolvedObjects: ResolvedMerkleObject[];
}

export interface DecodedInnerCard {
  run: CodecRun;
  codecId: number | null;
  codecName: string;
  codecSha256: string;
  merkle?: MerkleDecodeTelemetry;
}

export type InnerCardDecoder = (
  card: Card,
  opts: { fetchFn: typeof fetch; hasCustomFetch: boolean; useWorker?: boolean; maxInputBytes?: number },
) => Promise<DecodedInnerCard>;

export interface ResolvedLinkedFile {
  index: number;
  sourceKind: "shc2" | "fhir";
  contentType: string;
  bundle: any | null;
  text: string;
  shlink?: EmbeddedLink;
  trust: LinkedTrustStatus;
  /** Signed-card inspection metadata when `sourceKind === "shc2"` and wrapper is `ENVELOPE_SIGNED`. */
  remoteShc2: RemoteShc2Info | null;
  /** Non-null ONLY when a signed `application/shc2` card passed both signature AND card-binding checks. */
  verifiedShc2: RemoteShc2Info | null;
  /** Hash-list inspection metadata when `sourceKind === "shc2"` and wrapper is `ENVELOPE_HASH_LISTED`. */
  hashListAuth?: HashListedAuthStatus;
  engine: VerifyEngine | null;
  shc2RawBytes?: Uint8Array;
  jweHeader?: Record<string, unknown>;
  location?: string;
  remoteCodecName?: string;
  remoteCodecId?: number | null;
  remoteCodecSha256?: string;
  decodeError?: string;
}

export interface ResolvedShlinkResult {
  resolution: ShlResolution;
  /** Every resolved linked file (all `application/shc2` files, or if none, all `application/fhir+json` files). */
  resolvedFiles: ResolvedLinkedFile[];
  /** Currently selected file index (defaults to 0). */
  activeIndex: number;
  /** True when the JWE was served from the local browser demo fallback (`X-SHC2-Demo-SHL: localStorage`). */
  localDemoShl?: boolean;
  /** Convenience view of all decoded FHIR Bundles across `resolvedFiles`. */
  bundles: any[];
  /** Convenience mirrors of `resolvedFiles[0]` for single-file callers. */
  primaryBundle: any | null;
  primaryText: string;
  remoteShc2: RemoteShc2Info | null;
  verifiedShc2: RemoteShc2Info | null;
  engine: VerifyEngine | null;
  shc2RawBytes?: Uint8Array;
  jweHeader?: Record<string, unknown>;
  remoteCodecName?: string;
  remoteCodecId?: number | null;
  remoteCodecSha256?: string;
}

export interface ResolveAndVerifyShlinkOptions {
  fetchFn?: typeof fetch;
  jwks?: Jwks;
  jwksIssuer?: string;
  allowedLinkedAlgs?: readonly number[];
  allowedBucketAlgs?: readonly string[];
  prefixLen?: 0 | 2 | 4;
  allowInsecureHttp?: boolean;
  innerRawBody?: Uint8Array | null;
  expectedBindsSha256?: Uint8Array;
  passcode?: string;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  useWorker?: boolean;
  /** Optional override for inner-card decoding (defaults to `decodeInnerCard` in `load.ts`). */
  decodeCard?: InnerCardDecoder;
}

/**
 * Resolves & decrypts an embedded SMART Health Link (`A256GCM` JWE), supporting both direct GET
 * and multi-file manifests.
 *
 * Follows D1–D3 strictly for EVERY `application/shc2` file (or every `application/fhir+json` file
 * when no `application/shc2` files are present):
 *  1. Parse wrapper (D3 refusal if 2-byte check fails, malformed wrapper, or reserved tags).
 *  2. Run applicable auth & card-binding checks BEFORE running any codec WASM:
 *     - `ENVELOPE_SIGNED`: `checkLinkedInlineEnvelope(...)`
 *     - `ENVELOPE_HASH_LISTED`: `checkHashListedEnvelope(...)`
 *     - Unsigned `application/shc2` / plain `application/fhir+json`: labelled `"Unsigned linked record"`
 *  3. Decode inner card through the sandboxed codec (`LIMITS.linkedInputBytes`) and return every
 *     file in `resolvedFiles` with its accurate D2 trust label (never hiding failed checks).
 */
export async function resolveAndVerifyShlink(
  shlink: EmbeddedLink,
  opts: ResolveAndVerifyShlinkOptions = {},
): Promise<ResolvedShlinkResult> {
  const baseFetchFn = opts.fetchFn ?? demoFetch;
  const decodeCard = opts.decodeCard ?? decodeInnerCard;
  let usedLocalDemoShl = false;

  const trackingFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await baseFetchFn(input, init);
    if (res.headers?.get("X-SHC2-Demo-SHL") === "localStorage") {
      usedLocalDemoShl = true;
    }
    return res;
  }) as typeof fetch;

  const resolution = await resolveShl(shlink, {
    fetchFn: trackingFetch,
    passcode: opts.passcode,
    recipient: "SMART Health Cards Lab Viewer",
    allowInsecureHttp: opts.allowInsecureHttp ?? false,
  });

  const expectedBindsBytes =
    opts.expectedBindsSha256 ??
    (opts.innerRawBody ? await computePreviewBinding(opts.innerRawBody) : undefined);
  const expectedBindsSha256Hex = expectedBindsBytes ? hex(expectedBindsBytes) : undefined;

  const resolvedFiles: ResolvedLinkedFile[] = [];

  // Prefer `application/shc2` files over plain `application/fhir+json` (direct + multi-file manifests).
  const shc2Files = resolution.files.filter(
    (f): f is Extract<ShlResolution["files"][number], { kind: "shc2" }> => f.kind === "shc2",
  );

  if (shc2Files.length > 0) {
    for (let i = 0; i < shc2Files.length; i++) {
      const shc2File = shc2Files[i]!;
      // Step 1 (D3): Parse wrapper (throws CardError on damaged check, malformed wrapper, reserved tags)
      const env = parseEnvelopeChecked(shc2File.cardBytes);

      let trust: LinkedTrustStatus;
      let remoteShc2: RemoteShc2Info | null = null;
      let verifiedShc2: RemoteShc2Info | null = null;
      let hashListAuth: HashListedAuthStatus | undefined;
      let engine: VerifyEngine | null = null;

      const issuerFetch = typeof window !== "undefined" && baseFetchFn === demoFetch
        ? evidenceFetch(trackingFetch) : trackingFetch;
      // Step 2 (D1): Run auth & binding checks BEFORE decoding codec WASM!
      if (env.auth.kind === "inline-sig") {
        const inlineRes = await checkLinkedInlineEnvelope(env, shc2File.cardBytes.length, {
          fetchFn: issuerFetch,
          jwks: opts.jwks,
          jwksIssuer: opts.jwksIssuer,
          allowedLinkedAlgs: opts.allowedLinkedAlgs,
          expectedBindsBytes,
          expectedBindsSha256Hex,
          wasmBytes: opts.wasmBytes,
          forceWasm: opts.forceWasm,
        });
        trust = inlineRes.trust;
        remoteShc2 = inlineRes.remoteShc2;
        verifiedShc2 = inlineRes.verifiedShc2;
        engine = inlineRes.engine;
      } else if (env.auth.kind === "hash-bucket") {
        hashListAuth = await checkHashListedEnvelope(env, {
          fetchFn: issuerFetch,
          jwks: opts.jwks,
          jwksIssuer: opts.jwksIssuer,
          prefixLen: opts.prefixLen,
          allowedBucketAlgs: opts.allowedBucketAlgs,
          wasmBytes: opts.wasmBytes,
          forceWasm: opts.forceWasm,
        });
        engine = "engine" in hashListAuth && hashListAuth.engine ? hashListAuth.engine : null;
        trust = hashListedToLinkedTrust(hashListAuth);
      } else {
        trust = {
          kind: "linked-unsigned",
          trustLevel: "caution",
          loud: false,
          label: "Unsigned linked record",
        };
      }

      // Step 3 (D1): Decode inner card AFTER auth/binding checks, using linked-record input limit.
      let decoded: DecodedInnerCard | null = null;
      let decodeError: string | undefined;
      try {
        decoded = await decodeCard(env.inner, {
          fetchFn: trackingFetch,
          hasCustomFetch: Boolean(opts.fetchFn),
          useWorker: opts.useWorker,
          maxInputBytes: LIMITS.linkedInputBytes,
        });
      } catch (e) {
        // D3 refusals (audit/host-limit failures) are always refused outright.
        if (e instanceof CardError && e.refusal) throw e;
        // If auth already failed loudly (e.g. forged inner payload broke codec), keep the loud trust status visible.
        if (trust.loud) {
          decodeError = (e as Error).message;
        } else {
          throw e;
        }
      }

      const bundle = decoded?.run.bundle ?? null;
      const text = bundle && decoded ? decoded.run.text : "";

      resolvedFiles.push({
        index: i,
        sourceKind: "shc2",
        contentType: shc2File.contentType,
        bundle,
        text,
        shlink: decoded?.run.shlink,
        trust,
        remoteShc2,
        verifiedShc2,
        ...(hashListAuth ? { hashListAuth } : {}),
        engine,
        shc2RawBytes: shc2File.cardBytes,
        jweHeader: shc2File.jweHeader,
        location: shc2File.location,
        remoteCodecName: decoded?.codecName,
        remoteCodecId: decoded?.codecId,
        remoteCodecSha256: decoded?.codecSha256,
        ...(decodeError ? { decodeError } : {}),
      });
    }
  } else {
    // Fallback: plain `application/fhir+json` files (always unsigned — NEVER called verified!).
    const fhirFiles = resolution.files.filter(
      (f): f is Extract<ShlResolution["files"][number], { kind: "fhir" }> => f.kind === "fhir",
    );
    for (let i = 0; i < fhirFiles.length; i++) {
      const fhirFile = fhirFiles[i]!;
      const text = JSON.stringify(fhirFile.bundle);
      resolvedFiles.push({
        index: i,
        sourceKind: "fhir",
        contentType: fhirFile.contentType,
        bundle: fhirFile.bundle,
        text,
        trust: {
          kind: "linked-unsigned",
          trustLevel: "caution",
          loud: false,
          label: "Unsigned linked record",
        },
        remoteShc2: null,
        verifiedShc2: null,
        engine: null,
        jweHeader: fhirFile.jweHeader,
        location: fhirFile.location,
      });
    }
  }

  const first = resolvedFiles[0];
  const bundles = resolvedFiles.map((f) => f.bundle).filter(Boolean);

  return {
    resolution,
    resolvedFiles,
    activeIndex: 0,
    ...(usedLocalDemoShl ? { localDemoShl: true } : {}),
    bundles,
    primaryBundle: first?.bundle ?? null,
    primaryText: first?.text ?? "",
    remoteShc2: first?.remoteShc2 ?? null,
    verifiedShc2: first?.verifiedShc2 ?? null,
    engine: first?.engine ?? null,
    shc2RawBytes: first?.shc2RawBytes,
    jweHeader: first?.jweHeader ?? resolution.rawFiles[0]?.jweHeader,
    remoteCodecName: first?.remoteCodecName,
    remoteCodecId: first?.remoteCodecId,
    remoteCodecSha256: first?.remoteCodecSha256,
  };
}

/** Alias for `resolveAndVerifyShlink`. */
export const resolveEmbeddedShlink = resolveAndVerifyShlink;
