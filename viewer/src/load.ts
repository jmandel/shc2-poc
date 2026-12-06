/**
 * load.ts — the single input seam for the SHC vNext viewer (Protocol v0.2).
 *
 * Handles:
 *  (a) `#sample=<name>` / `?sample=<name>` — synthetic `cycle-log` samples stored as compact
 *      encoded cards and decoded on demand through `cycle-log.wasm`
 *  (b) pasted / dropped FHIR R4/R5 Bundle JSON — parsed and dispatched via FHIR-native `resolvePlugins()`
 *  (c) `#shc2:/<digits>` or `#shc2:/b/<base64url>` — unsigned cards, hash-listed cards
 *      (`ENVELOPE_HASH_LISTED`), signed cards (`ENVELOPE_SIGNED`), and embedded links
 *      (`{ bundle?, shlink? }`), following D1–D3 check-then-show semantics.
 *  (d) On-demand WASM codec fetch (`../codecs/1.wasm` and `../codecs/sha256/<hex>.wasm`) with
 *      SHA-256 pin verification, in-memory caching, `shc_info()`, and isolated Web Worker
 *      execution (`runCodecInWorker`) for all browser codec runs.
 */
import { SAMPLES } from "./generated/samples.ts";
import { CODEC_PINS, CODECS } from "./generated/codecs.ts";
import { CARDS } from "./generated/cards.ts";
import { GENERIC_CARDS, type GenericCardEntry } from "./generated/generic-cards.ts";
import { EXTENSIONS, type ExtensionCodecEntry, type ExtensionSampleEntry } from "./generated/extensions.ts";
import {
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_ES384_KID,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  DEMO_JWKS,
  type DemoCardItem,
  type DemoCardKind,
} from "./generated/demo-cards.ts";
import { cardBytesFromText, digitsToBytes, SCHEME } from "../../src/transport.ts";
import {
  AUTH_ALG,
  authAlgName,
  BIND_NONE,
  BIND_TO_CARD,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SIGNED,
  isPostQuantumAlg,
  parseEnvelope,
  type Card,
  type ParsedEnvelope,
} from "../../src/card.ts";
import {
  CodecError,
  hex,
  LIMITS,
  runCodec,
  sha256,
  type CodecInfo,
  type CodecRun,
  type EmbeddedLink,
} from "../../src/host.ts";
import { runCodecInWorker } from "../../src/worker-host.ts";
import {
  computePreviewBinding,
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
import { b64uDecode, resolveShl, type ShlResolution } from "../../src/shl.ts";
import {
  ML_DSA_65_PK_BYTES,
  ML_DSA_65_SIG_BYTES,
  ML_DSA_65_WASM_SHA256,
  verifyMlDsa65Native,
} from "../../verify/verifier.ts";

export {
  GENERIC_CARDS,
  EXTENSIONS,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_ES384_KID,
  DEMO_ISSUER_URL,
  DEMO_JWKS,
  DEFAULT_ALLOWED_BUCKET_ALGS,
  DEFAULT_ALLOWED_INLINE_ALGS,
  DEFAULT_ALLOWED_LINKED_ALGS,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SIGNED,
  BIND_NONE,
  BIND_TO_CARD,
  type GenericCardEntry,
  type ExtensionCodecEntry,
  type ExtensionSampleEntry,
  type DemoCardItem,
  type DemoCardKind,
  type EmbeddedLink,
};

export type VerifyEngine = "Native WebCrypto" | "Policy-Pinned 14 KB WASM";

export type TrustLevel = "positive" | "neutral" | "caution" | "loud";

export const ES384_VERIFIED_DETAIL =
  "Verified offline with ECDSA P-384 / SHA-384 (alg_id = 4, 96 B signature). Classical transitional algorithm for offline QR cards — not quantum-resistant.";

export const ML_DSA_65_VERIFIED_DETAIL =
  "Verified offline with FIPS 204 ML-DSA-65 (alg_id = 1, 3,309 B signature). Post-quantum signature algorithm.";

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

/** What is known about the card most recently decoded, for the page to state. */
export interface CardInfo {
  bytes: Uint8Array;
  cardBytes: number;
  digits: number;
  codecId: number | null;
  codecName: string;
  codecSha256: string;
  codecInfo?: CodecInfo | null;
  bundleBytes: number;
  milliseconds: number;
  shlinkOnly: boolean;
}

export interface LoadedRecord {
  bundle: any | null;
  shlink?: EmbeddedLink;
  text: string;
  card: CardInfo | null;
  envelope: ParsedEnvelope | null;
  auth: AuthStatus;
}

export interface LoadOptions {
  fetchFn?: typeof fetch;
  jwks?: Jwks;
  jwksIssuer?: string;
  publicKeyBytes?: Uint8Array;
  allowedAlgs?: readonly number[];
  allowedBucketAlgs?: readonly string[];
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  useWorker?: boolean;
}

const UNSIGNED_AUTH: AuthStatus = {
  kind: "unsigned",
  trustLevel: "neutral",
  loud: false,
  label: "Unsigned. No issuer has vouched for this card.",
};

export let lastCard: CardInfo | null = null;
export let lastText = "";
export let lastEnvelope: ParsedEnvelope | null = null;
export let lastAuth: AuthStatus = UNSIGNED_AUTH;
export let lastShlink: EmbeddedLink | undefined = undefined;
export let lastInnerRawBody: Uint8Array | null = null;

export const SAMPLE_CARDS = new Map(
  CARDS.map((c) => [
    c.name,
    { digits: c.card, cardBytes: c.cardBytes, bundleBytes: SAMPLES.find((s) => s.name === c.name)!.bytes },
  ]),
);

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

function isDemoHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === DEMO_ISSUER ||
    h === "localhost" ||
    h === "127.0.0.1" ||
    h.endsWith(".ts.net")
  );
}

const DEMO_HASH_BUCKET_RE = /^\.well-known\/shc2-hashes\/([0-9a-fA-F]{2,4})\.json$/;
const DEMO_LOCAL_SHL_RE = /^demo-shl\/(local-[0-9a-zA-Z_-]+)\.jwe$/;

/**
 * Parses a local browser demo SHL value stored under `shc2-demo-shl:<slug>`.
 * Accepts either JSON `{ jwe, expiresAt? }` or a raw compact JWE string; returns `null` if expired or invalid.
 */
function readLocalDemoShlFromStorage(slug: string, nowMs = Date.now()): string | null {
  if (typeof localStorage === "undefined") return null;
  const key = `shc2-demo-shl:${slug}`;
  const stored = localStorage.getItem(key);
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { jwe?: unknown; expiresAt?: unknown };
      if (typeof parsed.jwe !== "string" || !parsed.jwe.trim()) return null;
      if (typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt)) {
        const expMs = parsed.expiresAt > 1e12 ? parsed.expiresAt : parsed.expiresAt * 1000;
        if (nowMs > expMs) return null;
      }
      return parsed.jwe.trim();
    } catch {
      return null;
    }
  }
  return trimmed;
}

/**
 * Creates a demo-origin-aware `fetch` wrapper (used by `demoFetch` and unit tests).
 *
 * When running on a demo origin (`lab.smarthealth.cards`, `localhost`, `127.0.0.1`, `*.ts.net`):
 * - Rewrites requests targeting `https://lab.smarthealth.cards/...` or `location.origin/...` to the
 *   current site root so static demo artifacts load cleanly over HTTPS, localhost, or Tailnet HTTP.
 * - On HTTP 404 for `.well-known/shc2-hashes/<prefix>.json`, checks `localStorage` under
 *   `shc2-demo-bucket:<prefix>` and returns `200` with `X-SHC2-Demo-Bucket: localStorage`.
 * - On HTTP 404 for GET `demo-shl/local-*.jwe`, checks `localStorage` under
 *   `shc2-demo-shl:<slug>` (parsing JSON `{ jwe, expiresAt }` or raw JWE, ignoring expired entries)
 *   and returns `200` with `X-SHC2-Demo-SHL: localStorage`.
 *
 * All external issuer URLs pass through to `baseFetch()` untouched.
 */
export function createDemoFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (isBrowserHttp()) {
      const pageHost = new URL(location.href).hostname;
      if (isDemoHost(pageHost)) {
        const demoPrefixes = Array.from(new Set([`${DEMO_ISSUER_URL}/`, `${location.origin}/`]));
        const matchedPrefix = demoPrefixes.find((p) => urlStr.startsWith(p));
        if (matchedPrefix) {
          const relPathWithQuery = urlStr.slice(matchedPrefix.length);
          const relPath = relPathWithQuery.split("?")[0]!;
          // Browser-minted local demo SHL files and demo hash buckets live in localStorage —
          // serve directly before network fetch to avoid noisy 404 console errors.
          if (method === "GET" && typeof localStorage !== "undefined") {
            const shlMatch = DEMO_LOCAL_SHL_RE.exec(relPath);
            if (shlMatch) {
              const jwe = readLocalDemoShlFromStorage(shlMatch[1]!);
              if (jwe) {
                return new Response(jwe, {
                  status: 200,
                  headers: {
                    "Content-Type": "application/jose",
                    "X-SHC2-Demo-SHL": "localStorage",
                  },
                });
              }
            }
            const bucketMatch = DEMO_HASH_BUCKET_RE.exec(relPath);
            if (bucketMatch) {
              const bucketPrefix = bucketMatch[1]!.toLowerCase();
              const stored = localStorage.getItem(`shc2-demo-bucket:${bucketPrefix}`);
              if (stored) {
                return new Response(stored, {
                  status: 200,
                  headers: {
                    "Content-Type": "application/json",
                    "X-SHC2-Demo-Bucket": "localStorage",
                  },
                });
              }
            }
          }
          const mapped = new URL(relPathWithQuery, new URL("../", location.href)).href;
          let res: Response;
          try {
            res = await baseFetch(mapped, init);
          } catch (e) {
            if (method === "GET" && relPath === ".well-known/jwks.json") {
              return new Response(JSON.stringify(DEMO_JWKS), {
                status: 200,
                headers: {
                  "Content-Type": "application/json",
                  "X-SHC2-Demo-Jwks": "embedded",
                },
              });
            }
            throw e;
          }
          if (!res.ok && method === "GET" && relPath === ".well-known/jwks.json") {
            return new Response(JSON.stringify(DEMO_JWKS), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                "X-SHC2-Demo-Jwks": "embedded",
              },
            });
          }
          if (res.status === 404 && method === "GET" && typeof localStorage !== "undefined") {
            const bucketMatch = DEMO_HASH_BUCKET_RE.exec(relPath);
            if (bucketMatch) {
              const bucketPrefix = bucketMatch[1]!.toLowerCase();
              const stored = localStorage.getItem(`shc2-demo-bucket:${bucketPrefix}`);
              if (stored) {
                return new Response(stored, {
                  status: 200,
                  headers: {
                    "Content-Type": "application/json",
                    "X-SHC2-Demo-Bucket": "localStorage",
                  },
                });
              }
            }
            const shlMatch = DEMO_LOCAL_SHL_RE.exec(relPath);
            if (shlMatch) {
              const slug = shlMatch[1]!;
              const jwe = readLocalDemoShlFromStorage(slug);
              if (jwe) {
                return new Response(jwe, {
                  status: 200,
                  headers: {
                    "Content-Type": "application/jose",
                    "X-SHC2-Demo-SHL": "localStorage",
                  },
                });
              }
            }
          }
          return res;
        }
      }
    } else if (method === "GET" && urlStr === `${DEMO_ISSUER_URL}/.well-known/jwks.json`) {
      // Offline / non-HTTP environment (e.g., Bun tests or file://): serve embedded multi-key DEMO_JWKS
      return new Response(JSON.stringify(DEMO_JWKS), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "X-SHC2-Demo-Jwks": "embedded",
        },
      });
    }
    return baseFetch(input, init);
  }) as typeof fetch;
}

export const demoFetch: typeof fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  createDemoFetch(fetch)(input, init)) as typeof fetch;

/* ---------- Lazy policy-pinned verify/ml-dsa-65.wasm loader ---------- */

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

let verifierWasmPromise: Promise<Uint8Array> | null = null;

/**
 * Lazily loads `verify/ml-dsa-65.wasm` (cached) and verifies its SHA-256 digest against the
 * policy-pinned `ML_DSA_65_WASM_SHA256` constant.
 */
export function loadVerifierWasm(fetchFn: typeof fetch = demoFetch): Promise<Uint8Array> {
  return (verifierWasmPromise ??= (async () => {
    let wasm: Uint8Array;
    if (isBrowserHttp()) {
      const url = new URL("../verify/ml-dsa-65.wasm", location.href).href;
      const res = await fetchFn(url, { method: "GET" });
      if (!res.ok) {
        verifierWasmPromise = null;
        throw new Error(`Could not fetch verify/ml-dsa-65.wasm: HTTP ${res.status}`);
      }
      wasm = new Uint8Array(await res.arrayBuffer());
    } else {
      const bunRuntime = (globalThis as { Bun?: { file: (path: URL) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
      if (!bunRuntime) {
        verifierWasmPromise = null;
        throw new Error("Cannot load verify/ml-dsa-65.wasm in this environment");
      }
      const fileUrl = new URL("../../verify/ml-dsa-65.wasm", import.meta.url);
      wasm = new Uint8Array(await bunRuntime.file(fileUrl).arrayBuffer());
    }
    const digest = hex(await sha256(wasm));
    if (digest !== ML_DSA_65_WASM_SHA256) {
      verifierWasmPromise = null;
      throw new Error(`verify/ml-dsa-65.wasm SHA-256 mismatch (expected ${ML_DSA_65_WASM_SHA256.slice(0, 12)}…, got ${digest.slice(0, 12)}…)`);
    }
    return wasm;
  })());
}

async function resolveVerifierConfig(opts?: {
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{ wasmBytes?: Uint8Array; engine: VerifyEngine }> {
  const nativeOk = !opts?.forceWasm && (await hasNativeMlDsa65());
  if (nativeOk) {
    return { wasmBytes: opts?.wasmBytes, engine: "Native WebCrypto" };
  }
  const wasmBytes = opts?.wasmBytes ?? (await loadVerifierWasm(opts?.fetchFn ?? demoFetch));
  return { wasmBytes, engine: "Policy-Pinned 14 KB WASM" };
}

/* ---------- Unified on-demand WASM codec loader ---------- */

/** In-memory cache of SHA-256 verified codec WASM binaries, keyed by `sha256:<hex>`. */
const codecWasmCache = new Map<string, Uint8Array>();

/** Clears the in-memory codec WASM cache (for tests verifying fetch & SHA-256 rejection). */
export function clearCodecWasmCache(): void {
  codecWasmCache.clear();
}

interface CodecWasmSpec {
  name?: string;
  sha256: string;
  url: string;
  localName?: string;
}

async function loadCodecWasm(
  spec: CodecWasmSpec,
  fetchFn: typeof fetch,
  hasCustomFetch: boolean,
): Promise<Uint8Array> {
  const digest = spec.sha256;
  const cacheKey = `sha256:${digest}`;
  const cached = codecWasmCache.get(cacheKey);
  if (cached) return cached;

  const label = spec.name ? `the ${spec.name} codec` : "this hash-addressed codec";
  let wasm: Uint8Array;
  if (isBrowserHttp()) {
    const url = new URL(spec.url, location.href).href;
    let res: Response;
    try {
      res = await fetchFn(url, { method: "GET" });
    } catch (e) {
      if (spec.name) {
        throw new CardError(`Could not fetch ${label} (${digest.slice(0, 12)}…): ${(e as Error).message}`);
      }
      throw new CardError(
        `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. Could not fetch ${url}: ${(e as Error).message}`,
      );
    }
    if (!res.ok) {
      if (spec.name) {
        throw new CardError(`Could not load ${label} (${digest.slice(0, 12)}…): server returned HTTP ${res.status}.`);
      }
      throw new CardError(
        `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. Server returned HTTP ${res.status} for ${spec.url}, so this viewer cannot open this card.`,
      );
    }
    wasm = new Uint8Array(await res.arrayBuffer());
  } else if (hasCustomFetch) {
    const rel = spec.url.replace(/^\.\.\//, "");
    const url = `${DEMO_ISSUER_URL}/${rel}`;
    let res: Response | null = null;
    try {
      res = await fetchFn(url, { method: "GET" });
    } catch {
      res = null;
    }
    if (res && res.ok) {
      wasm = new Uint8Array(await res.arrayBuffer());
    } else if (spec.localName) {
      // Offline Bun tests may supply a custom fetchFn that only mocks issuer endpoints (JWKS/buckets/SHLs)
      const bunRuntime = (globalThis as { Bun?: { file: (path: URL) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
      if (!bunRuntime) {
        throw new CardError(`Could not load ${label} (${digest.slice(0, 12)}…).`);
      }
      const fileUrl = new URL(`../../codecs/${spec.localName}/${spec.localName}.wasm`, import.meta.url);
      wasm = new Uint8Array(await bunRuntime.file(fileUrl).arrayBuffer());
    } else {
      throw new CardError(
        `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. Fetching the module returned ${res ? `HTTP ${res.status}` : "a network error"}.`,
      );
    }
  } else if (spec.localName) {
    const bunRuntime = (globalThis as { Bun?: { file: (path: URL) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
    if (!bunRuntime) {
      throw new CardError(`Cannot load ${label} (${digest.slice(0, 12)}…) in this environment.`);
    }
    const fileUrl = new URL(`../../codecs/${spec.localName}/${spec.localName}.wasm`, import.meta.url);
    wasm = new Uint8Array(await bunRuntime.file(fileUrl).arrayBuffer());
  } else {
    throw new CardError(
      `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. This viewer runs only its registered codecs and published hash-addressed codecs, so it cannot open this card.`,
    );
  }

  const actual = hex(await sha256(wasm));
  if (actual !== digest) {
    throw new CardError(
      `The ${spec.name ?? "hash-addressed"} codec failed SHA-256 verification (expected ${digest.slice(0, 12)}…, got ${actual.slice(0, 12)}…). Refusing to run it.`,
    );
  }

  codecWasmCache.set(cacheKey, wasm);
  return wasm;
}

export type Source =
  | { kind: "sample"; name: string }
  | { kind: "json"; text: string }
  | { kind: "shc2"; digits: string }
  /** a fragment that is none of the above: said so, rather than silently showing the index */
  | { kind: "unknown"; fragment: string }
  | { kind: "none" };

export const SAMPLE_LIST: { name: string; title: string }[] = SAMPLES.map(({ name, title }) => ({ name, title }));

/** Read the source named by the URL fragment (or query string). */
export function sourceFromLocation(loc: { hash: string; search: string } = location): Source {
  let frag = loc.hash.replace(/^#/, "");
  try { frag = decodeURIComponent(frag); } catch { /* keep it as typed; a malformed escape is reported below */ }
  if (frag.startsWith("shc2:/")) return { kind: "shc2", digits: frag.slice("shc2:/".length) };
  const params = new URLSearchParams(frag.includes("=") ? frag : loc.search);
  const name = params.get("sample");
  if (name) return { kind: "sample", name };
  if (frag.trim()) return { kind: "unknown", fragment: frag };
  return { kind: "none" };
}

export class NoSource extends Error {}
/** A fragment the viewer does not recognise. */
export class UnknownLink extends Error {}
/** The message for a card whose 2-byte check fails: cut short or changed on the way (D3 refusal). */
export const CHECK_FAILED = "This code or link is incomplete or was changed on the way, so it cannot be opened. Scan the code again, or copy the whole link again.";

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

/* ---------- Cryptographic Inspection & D1/D2 Check Helpers ---------- */

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function signedVerifiedDetail(algId: number, algName: string, postQuantum: boolean): string {
  if (algId === AUTH_ALG.ES384) return ES384_VERIFIED_DETAIL;
  if (algId === AUTH_ALG.ML_DSA_65) return ML_DSA_65_VERIFIED_DETAIL;
  return postQuantum
    ? `Verified offline with ${algName} (alg_id = ${algId}). Post-quantum signature algorithm.`
    : `Verified offline with ${algName} (alg_id = ${algId}). Classical signature algorithm — not quantum-resistant.`;
}

function formatSignedOkLabel(opts: {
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

function sigHexPreview(sig: Uint8Array, previewBytes = 24): string {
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

function inspectBucketJwsText(bucketText: string): {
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

/** The text after "shc2:/" -> card bytes, with each way it can fail put in plain terms. */
function cardText(body: string): Uint8Array {
  if (body.startsWith("b/")) {
    if (body.length === 2) throw new CardError(`The link has nothing after "${SCHEME}b/"; the text that holds the record is missing.`, undefined, true);
    try { return cardBytesFromText(SCHEME + body); }
    catch (e) {
      const m = (e as Error).message;
      if (/not base64url/.test(m)) throw new CardError(`The link must contain only letters, digits, "-" and "_" after "${SCHEME}b/", but this one has other characters. It may have been copied incompletely or changed by the program it passed through.`, undefined, true);
      throw new CardError(CHECK_FAILED, undefined, true);
    }
  }
  return digitsToBytes(body);
}

/** Parses raw card bytes with D3 refusal messages for damaged check, malformed wrapper, or reserved tags. */
function parseEnvelopeChecked(bytes: Uint8Array): ParsedEnvelope {
  try {
    return parseEnvelope(bytes);
  } catch (e) {
    const m = (e as Error).message;
    if (/card check failed|card is too short/.test(m)) throw new CardError(CHECK_FAILED, undefined, true);
    if (/truncated codec reference/.test(m)) throw new CardError("The card is empty: it does not even say which codec reads it.", undefined, true);
    if (/truncated codec hash/.test(m)) throw new CardError("The card names its codec by a hash, but the hash is cut off. The code is incomplete.", undefined, true);
    if (/unsupported auth envelope|unsupported reserved key_ref|unsupported bind_kind|truncated .*auth|invalid auth|truncated key_ref|invalid key_ref|truncated bind_kind|truncated preview binding|truncated inline-sig|inline signature|truncated sig_len/.test(m)) {
      throw new CardError(`The card's authentication wrapper is damaged or uses a reserved/unsupported format (${m}).`, undefined, true);
    }
    throw new CardError("The card's codec reference is malformed; the code is damaged.", undefined, true);
  }
}

/** The text after "shc2:/" -> parsed envelope + raw card bytes (D3 refusals throw CardError). */
function readEnvelope(digits: string): { envelope: ParsedEnvelope; bytes: Uint8Array } {
  if (!digits) throw new CardError(`The code has nothing after "${SCHEME}"; the digits that hold the record are missing.`, undefined, true);
  let bytes: Uint8Array;
  try { bytes = cardText(digits); }
  catch (e) {
    if (e instanceof CardError) throw e;
    const m = (e as Error).message;
    if (/not a digit string/.test(m)) throw new CardError("The code must be digits only after \"shc2:/\", but this one contains other characters. It may have been copied incompletely or edited.", undefined, true);
    throw new CardError(CHECK_FAILED, undefined, true);
  }
  return { envelope: parseEnvelopeChecked(bytes), bytes };
}

/** What a codec failure means for the person holding the card. */
function codecFailure(name: string, e: unknown): string {
  if (e instanceof CodecError) {
    const said = e.message ? ` (codec message: ${e.message})` : "";
    switch (e.status) {
      case "MALFORMED": return `The ${name} codec could not read this card: it is damaged, cut off, or was not made for this codec${said}.`;
      case "UNSUPPORTED": return `This card uses a version or feature of ${name} that the codec shipped with this viewer does not support${said}.`;
      case "LIMIT": return `The record on this card exceeded the host execution limit${said}.`;
      default: return `The viewer stopped the ${name} codec: ${e.message}.`;
    }
  }
  return `The ${name} codec failed while reading this card, which means the card is damaged or was not made for this codec.`;
}

/**
 * Shared hash-list checker (D1/D2) used for BOTH scanned hash-listed cards AND
 * hash-listed `application/shc2` linked records. Always runs BEFORE codec WASM decode.
 */
async function checkHashListedEnvelope(
  envelope: ParsedEnvelope,
  opts: {
    fetchFn: typeof fetch;
    jwks?: Jwks;
    jwksIssuer?: string;
    allowedBucketAlgs?: readonly string[];
    wasmBytes?: Uint8Array;
    forceWasm?: boolean;
  },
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
      if (fallback.status !== "unreachable" && !(fallback.status === "not-listed" && fallback.reason?.includes("HTTP 404"))) {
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

/**
 * Full v0.2 loader returning bundle, optional embedded link, auth status (D1/D2), and card metadata.
 * Check order (D1): 2-byte check + wrapper parse (D3) -> signature or hash-list check -> codec decode.
 * Failed signature or hash-list checks NEVER hide the decoded content; they return loud/caution labels (D2).
 */
export async function loadRecord(
  source: Source = sourceFromLocation(location),
  opts: LoadOptions = {},
): Promise<LoadedRecord> {
  lastCard = null;
  lastText = "";
  lastEnvelope = null;
  lastAuth = UNSIGNED_AUTH;
  lastShlink = undefined;
  lastInnerRawBody = null;

  switch (source.kind) {
    case "sample": {
      const s = SAMPLES.find((x) => x.name === source.name);
      if (!s) throw new Error(`No sample named "${source.name}". Available: ${SAMPLES.map((x) => x.name).join(", ")}.`);
      const cardEntry = SAMPLE_CARDS.get(s.name);
      if (!cardEntry) throw new Error(`No encoded card found for sample "${source.name}".`);
      const { envelope } = readEnvelope(cardEntry.digits);
      const fetchFn = opts.fetchFn ?? demoFetch;
      const decoded = await decodeInnerCard(envelope.inner, {
        fetchFn,
        hasCustomFetch: Boolean(opts.fetchFn),
        useWorker: opts.useWorker,
        maxInputBytes: LIMITS.inputBytes,
      });
      lastText = decoded.run.text;
      return { bundle: decoded.run.bundle, text: lastText, card: null, envelope: null, auth: UNSIGNED_AUTH };
    }
    case "json": {
      let b: any;
      try { b = JSON.parse(source.text); } catch (e) { throw new Error(`Not valid JSON: ${(e as Error).message}`); }
      if (b?.resourceType !== "Bundle") throw new Error(`Expected a FHIR Bundle; got resourceType "${b?.resourceType ?? "none"}".`);
      return { bundle: b, text: source.text, card: null, envelope: null, auth: UNSIGNED_AUTH };
    }
    case "shc2": {
      // Step 1 (D3): 2-byte check + wrapper parse (refused outright if damaged or reserved tags)
      const { envelope, bytes } = readEnvelope(source.digits);
      const fetchFn = opts.fetchFn ?? demoFetch;
      let authStatus: AuthStatus = UNSIGNED_AUTH;

      // Step 2 (D1): Run signature / hash-list checks BEFORE running any codec WASM!
      if (envelope.auth.kind === "inline-sig") {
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
              fetchFn,
            });
          } catch (e) {
            initErr = (e as Error).message;
          }
        }

        if (!verCfg) {
          authStatus = {
            kind: "signed-unchecked",
            trustLevel: "caution",
            loud: false,
            label: "Signed, but the signature could not be checked.",
            status: "unreachable",
            ...inlineBase,
            reason: initErr ?? "Signature verifier could not initialize",
          };
        } else {
          let res;
          try {
            res = await verifyCardInline(envelope, {
              fetchFn,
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
            authStatus = {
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
          } else if (res.status === "bad-sig") {
            authStatus = {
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
          } else {
            const uncheckedStatus: Exclude<InlineVerifyStatus, "ok" | "bad-sig" | "unbound"> =
              res.status === "unsupported-alg"
                ? "unsupported-alg"
                : res.status === "unreachable"
                  ? "unreachable"
                  : "key-not-found";
            authStatus = {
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
        }
      } else if (envelope.auth.kind === "hash-bucket") {
        authStatus = await checkHashListedEnvelope(envelope, {
          fetchFn,
          jwks: opts.jwks,
          jwksIssuer: opts.jwksIssuer,
          allowedBucketAlgs: opts.allowedBucketAlgs,
          wasmBytes: opts.wasmBytes,
          forceWasm: opts.forceWasm,
        });
      }

      // Step 3 (D1): Decode inner card through sandboxed codec AFTER checks have completed.
      let decoded;
      try {
        decoded = await decodeInnerCard(envelope.inner, {
          fetchFn,
          hasCustomFetch: Boolean(opts.fetchFn),
          useWorker: opts.useWorker,
          maxInputBytes: LIMITS.inputBytes,
        });
      } catch (e) {
        if (e instanceof CardError) {
          e.auth = authStatus;
          throw e;
        }
        throw new CardError((e as Error).message, authStatus);
      }

      const { run, codecId, codecName, codecSha256 } = decoded;
      lastText = run.text;
      lastEnvelope = envelope;
      lastAuth = authStatus;
      lastShlink = run.shlink;
      lastInnerRawBody = envelope.inner.rawBody;

      const cardInfo: CardInfo = {
        bytes,
        cardBytes: bytes.length,
        digits: source.digits.length,
        codecId,
        codecName,
        codecSha256,
        codecInfo: run.info ?? null,
        bundleBytes: run.outputBytes,
        milliseconds: run.milliseconds,
        shlinkOnly: !run.bundle && Boolean(run.shlink),
      };
      lastCard = cardInfo;

      return {
        bundle: run.bundle ?? null,
        shlink: run.shlink,
        text: run.text,
        card: cardInfo,
        envelope,
        auth: authStatus,
      };
    }
    case "unknown":
      throw new UnknownLink(
        `The part of the link after "#" ("${source.fragment.length > 40 ? source.fragment.slice(0, 40) + "…" : source.fragment}") is not a card, a sample or anything else this viewer opens. A card's link has "${SCHEME}" after the "#".`,
      );
    case "none":
      throw new NoSource("No Bundle given.");
  }
}

/**
 * Shared codec resolution & sandboxed execution (registered codecs AND hash-addressed codecs).
 * Routes ALL browser codec runs (QR/link cards AND linked records) through `runCodecInWorker`
 * when `Worker` is available, falling back to direct `runCodec` only in non-Worker environments.
 */
async function decodeInnerCard(
  card: Card,
  opts: { fetchFn: typeof fetch; hasCustomFetch: boolean; useWorker?: boolean; maxInputBytes?: number },
): Promise<{
  run: CodecRun;
  codecId: number | null;
  codecName: string;
  codecSha256: string;
}> {
  let codecId: number | null;
  let fallbackCodecName: string;
  let codecSha256: string;
  let wasm: Uint8Array;

  if ("id" in card.codec) {
    const id = card.codec.id;
    const codec = CODECS.find((c) => c.id === id);
    if (!codec) {
      throw new CardError(
        `This card needs codec number ${id}, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`,
        undefined,
        true,
      );
    }
    codecId = codec.id;
    fallbackCodecName = codec.name;
    codecSha256 = codec.sha256;
    wasm = await loadCodecWasm(
      { name: codec.name, sha256: codec.sha256, url: codec.url, localName: codec.name },
      opts.fetchFn,
      opts.hasCustomFetch,
    );
  } else {
    const digest = hex(card.codec.sha256);
    const codec = CODECS.find((c) => c.sha256 === digest);
    if (codec) {
      codecId = codec.id;
      fallbackCodecName = codec.name;
      codecSha256 = codec.sha256;
      wasm = await loadCodecWasm(
        { name: codec.name, sha256: codec.sha256, url: codec.url, localName: codec.name },
        opts.fetchFn,
        opts.hasCustomFetch,
      );
    } else {
      const pinned = CODEC_PINS.find((c) => c.sha256 === digest);
      if (pinned) {
        codecId = null;
        fallbackCodecName = pinned.name;
        codecSha256 = pinned.sha256;
        wasm = await loadCodecWasm(
          { name: pinned.name, sha256: pinned.sha256, url: pinned.url, localName: pinned.name },
          opts.fetchFn,
          opts.hasCustomFetch,
        );
      } else {
        const ext = EXTENSIONS.find((e) => e.sha256 === digest);
        codecId = null;
        fallbackCodecName = ext?.name ?? `sha256:${digest.slice(0, 12)}`;
        codecSha256 = digest;
        wasm = await loadCodecWasm(
          {
            name: ext?.name,
            sha256: digest,
            url: `../codecs/sha256/${digest}.wasm`,
            localName: ext?.name,
          },
          opts.fetchFn,
          opts.hasCustomFetch,
        );
      }
    }
  }

  const maxInputBytes = opts.maxInputBytes ?? LIMITS.inputBytes;
  const useWorker = opts.useWorker ?? typeof Worker !== "undefined";
  let run: CodecRun;
  try {
    run = useWorker
      ? await runCodecInWorker(wasm, card.input, {
          maxInputBytes,
          timeoutMs: LIMITS.timeoutMs,
        })
      : await runCodec(wasm, card.input, { maxInputBytes });
  } catch (e) {
    const isRefusal = e instanceof CodecError && (e.status === "HOST" || e.status === "LIMIT");
    throw new CardError(codecFailure(fallbackCodecName, e), undefined, isRefusal);
  }

  const codecName = run.info?.name ?? fallbackCodecName;
  return { run, codecId, codecName, codecSha256 };
}

/** Backward-compatible loader returning the decoded FHIR Bundle (or `null` for link-only cards). */
export async function loadBundle(
  source: Source = sourceFromLocation(location),
  opts?: LoadOptions,
): Promise<any> {
  const rec = await loadRecord(source, opts);
  return rec.bundle;
}

/* ---------- Embedded Link Resolution & Linked Record Verification (D1–D3) ---------- */

export interface RemoteShc2Info {
  valid: boolean;
  /** Structured status from `verifyCardInline` (D2). */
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
  allowInsecureHttp?: boolean;
  innerRawBody?: Uint8Array | null;
  expectedBindsSha256?: Uint8Array;
  passcode?: string;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  useWorker?: boolean;
}

/**
 * Resolves & decrypts an embedded SMART Health Link (`A256GCM` JWE), supporting both direct GET
 * and multi-file manifests.
 *
 * Follows D1–D3 strictly for EVERY `application/shc2` file (or every `application/fhir+json` file
 * when no `application/shc2` files are present):
 *  1. Parse wrapper (D3 refusal if 2-byte check fails, malformed wrapper, or reserved tags).
 *  2. Run applicable auth & card-binding checks BEFORE running any codec WASM:
 *     - `ENVELOPE_SIGNED`: `verifyCardInline(..., { expectedBindsSha256 })`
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

      // Step 2 (D1): Run auth & binding checks BEFORE decoding codec WASM!
      if (env.auth.kind === "inline-sig") {
        const inlineAuth = env.auth;
        const algName = authAlgName(inlineAuth.algId);
        const postQuantum = isPostQuantumAlg(inlineAuth.algId);
        const kidPrefixHex =
          inlineAuth.keyRef.kind === "iss-kid"
            ? hex(inlineAuth.keyRef.kidPrefix)
            : hex(inlineAuth.keyRef.hint);
        const defaultIssuer = inlineAuth.keyRef.kind === "iss-kid" ? inlineAuth.keyRef.iss : undefined;
        const bindKind = inlineAuth.bindsSha256 ? BIND_TO_CARD : BIND_NONE;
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
          innerBodyBytes: env.inner.rawBody.length,
          cardBytes: shc2File.cardBytes.length,
          ...(bindsSha256Hex ? { bindsSha256Hex } : {}),
          ...(expectedBindsSha256Hex ? { expectedBindsSha256Hex } : {}),
          issuer: defaultIssuer,
        };

        const allowedLinkedAlgs = opts.allowedLinkedAlgs ?? DEFAULT_ALLOWED_LINKED_ALGS;
        const isSupportedAndAllowed =
          (inlineAuth.algId === AUTH_ALG.ML_DSA_65 || inlineAuth.algId === AUTH_ALG.ES384) &&
          allowedLinkedAlgs.includes(inlineAuth.algId);

        let verCfg: { wasmBytes?: Uint8Array; engine?: VerifyEngine } | null = null;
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
              fetchFn: trackingFetch,
            });
            verCfg = resolvedCfg;
            engine = resolvedCfg.engine;
          } catch (e) {
            initErr = (e as Error).message;
          }
        }

        if (!verCfg) {
          const reason = `Signature verifier could not initialize: ${initErr ?? "unknown error"}`;
          remoteShc2 = {
            ...baseInfo,
            valid: false,
            status: "unreachable",
            sigValid: false,
            engine: null,
            reason,
          };
          trust = {
            kind: "linked-signed-unchecked",
            trustLevel: "caution",
            loud: false,
            label: "Signed, but the signature could not be checked.",
            algName,
            postQuantum,
            issuer: defaultIssuer,
            reason,
          };
        } else {
          let verRes;
          try {
            verRes = await verifyCardInline(env, {
              fetchFn: trackingFetch,
              jwks: opts.jwks,
              jwksIssuer: opts.jwksIssuer,
              allowedAlgs: allowedLinkedAlgs,
              expectedBindsSha256: expectedBindsBytes,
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
              expectedBindsSha256Hex,
              previewBound: expectedBindsBytes ? false : undefined,
              reason: (e as Error).message,
            };
          }

          const resolvedIss = verRes.iss ?? defaultIssuer ?? "unknown issuer";
          const issLabel = displayIssuer(resolvedIss);
          const resolvedAlgName = verRes.algName ?? algName;
          const resolvedPq = verRes.postQuantum ?? postQuantum;
          const isBound = verRes.previewBound === true;

          remoteShc2 = {
            ...baseInfo,
            algName: resolvedAlgName,
            postQuantum: resolvedPq,
            valid: verRes.valid && isBound,
            status: verRes.sigValid && !isBound ? "unbound" : verRes.status,
            sigValid: verRes.sigValid,
            issuer: verRes.iss ?? defaultIssuer,
            kid: verRes.kid,
            bindsSha256Hex: verRes.bindsSha256Hex ?? bindsSha256Hex,
            expectedBindsSha256Hex: verRes.expectedBindsSha256Hex ?? expectedBindsSha256Hex,
            previewBound: verRes.previewBound ?? false,
            engine,
            ...(verRes.reason ? { reason: verRes.reason } : {}),
          };

          if (verRes.sigValid && isBound) {
            verifiedShc2 = remoteShc2;
            trust = {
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
            };
          } else if (verRes.sigValid) {
            trust = {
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
            };
          } else if (verRes.status === "bad-sig") {
            trust = {
              kind: "linked-signed-invalid",
              trustLevel: "loud",
              loud: true,
              label: "Signature does not match. This card may have been altered or forged.",
              algName: resolvedAlgName,
              postQuantum: resolvedPq,
              issuer: resolvedIss,
              reason: verRes.reason ?? "Signature does not match",
            };
          } else {
            trust = {
              kind: "linked-signed-unchecked",
              trustLevel: "caution",
              loud: false,
              label: "Signed, but the signature could not be checked.",
              algName: resolvedAlgName,
              postQuantum: resolvedPq,
              issuer: resolvedIss,
              reason: verRes.reason ?? "Signature could not be checked",
            };
          }
        }
      } else if (env.auth.kind === "hash-bucket") {
        hashListAuth = await checkHashListedEnvelope(env, {
          fetchFn: trackingFetch,
          jwks: opts.jwks,
          jwksIssuer: opts.jwksIssuer,
          allowedBucketAlgs: opts.allowedBucketAlgs,
          wasmBytes: opts.wasmBytes,
          forceWasm: opts.forceWasm,
        });
        engine = "engine" in hashListAuth && hashListAuth.engine ? hashListAuth.engine : null;
        if (hashListAuth.kind === "hash-listed-ok") {
          trust = {
            kind: "linked-hash-listed-ok",
            trustLevel: "positive",
            loud: false,
            label: hashListAuth.label,
            algName: hashListAuth.algName,
            postQuantum: hashListAuth.postQuantum,
            issuer: hashListAuth.issuer,
          };
        } else if (hashListAuth.kind === "hash-listed-offline") {
          trust = {
            kind: "linked-hash-listed-offline",
            trustLevel: "caution",
            loud: false,
            label: hashListAuth.label,
            algName: hashListAuth.algName,
            postQuantum: hashListAuth.postQuantum,
            issuer: hashListAuth.issuer,
            reason: hashListAuth.reason,
          };
        } else if (hashListAuth.kind === "hash-listed-unchecked") {
          trust = {
            kind: "linked-hash-listed-unchecked",
            trustLevel: "caution",
            loud: false,
            label: hashListAuth.label,
            algName: hashListAuth.algName,
            postQuantum: hashListAuth.postQuantum,
            issuer: hashListAuth.issuer,
            reason: hashListAuth.reason,
          };
        } else if (hashListAuth.kind === "hash-listed-revoked") {
          trust = {
            kind: "linked-hash-listed-revoked",
            trustLevel: "loud",
            loud: true,
            label: hashListAuth.label,
            algName: hashListAuth.algName,
            postQuantum: hashListAuth.postQuantum,
            issuer: hashListAuth.issuer,
            reason: hashListAuth.reason,
          };
        } else {
          trust = {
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
      } else {
        trust = {
          kind: "linked-unsigned",
          trustLevel: "caution",
          loud: false,
          label: "Unsigned linked record",
        };
      }

      // Step 3 (D1): Decode inner card AFTER auth/binding checks, using linked-record input limit.
      let decoded: Awaited<ReturnType<typeof decodeInnerCard>> | null = null;
      let decodeError: string | undefined;
      try {
        decoded = await decodeInnerCard(env.inner, {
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
