/**
 * load.ts — the single input seam for the SHC vNext viewer (Protocol v0.2).
 *
 * Handles:
 *  (a) `#sample=<name>` — synthetic `cycle-log` Bundles embedded in `app.js`
 *  (b) pasted / dropped FHIR R4 Bundle JSON — parsed and dispatched via FHIR-native `resolvePlugins()`
 *  (c) `#shc2:/<digits>` or `#shc2:/b/<base64url>` — v0.1 unsigned cards AND v0.2 Russian-doll auth
 *      envelopes (Mode D Inline ML-DSA-65 verified BEFORE decode, Mode E k-anonymous ML-DSA-65 hash
 *      buckets, Mode F / 1A embedded SHLinks `{ bundle?, shlink? }`, and Mode E+F authenticated SHLink-only).
 *  (d) Permissionless SHA-256 WASM codec fetch (`../codecs/sha256/<hex>.wasm`) + `shc_info()` +
 *      single-pass isolated Web Worker execution (`runCodecIsolated` with 2 s timeout).
 */
import { SAMPLES } from "./generated/samples.ts";
import { CODECS } from "./generated/codecs.ts";
import { CARDS } from "./generated/cards.ts";
import { GENERIC_CARDS, type GenericCardEntry } from "./generated/generic-cards.ts";
import { EXTENSIONS, type ExtensionCodecEntry, type ExtensionSampleEntry } from "./generated/extensions.ts";
import { DEMO_CARDS, DEMO_ISSUER, DEMO_ISSUER_KID, DEMO_ISSUER_URL, type DemoCardItem } from "./generated/demo-cards.ts";
import { cardBytesFromText, digitsToBytes, SCHEME } from "../../src/transport.ts";
import {
  AUTH_ALG,
  AUTH_BIND_NONE,
  AUTH_BIND_PREVIEW_SHA256,
  parseEnvelope,
  type Card,
  type ParsedEnvelope,
} from "../../src/card.ts";
import {
  CodecError,
  hasStartSection,
  hex,
  LIMITS,
  parseDecodedOutput,
  readCodecInfo,
  runCodec,
  sha256,
  STATUS,
  type CodecInfo,
  type CodecRun,
  type ShlPayload,
  type Status,
} from "../../src/host.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { runCodecIsolated } from "../../src/worker-host.ts";
import {
  computePreviewBinding,
  computeSaltedCardHash,
  normalizeIssUrl,
  verifyCardInline,
  verifyCardOnlineHashBucket,
  type HashBucketPayload,
  type Jwks,
} from "../../src/auth.ts";
import { b64uDecode, resolveShl, type ShlResolution } from "../../src/shl.ts";
import {
  ML_DSA_65_PK_BYTES,
  ML_DSA_65_SIG_BYTES,
  ML_DSA_65_WASM_SHA256,
  verifyMlDsa65Native,
} from "../../verify/verifier.ts";
import { compile } from "../../site/shared/codec.ts";

export {
  GENERIC_CARDS,
  EXTENSIONS,
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  type GenericCardEntry,
  type ExtensionCodecEntry,
  type ExtensionSampleEntry,
  type DemoCardItem,
  type ShlPayload,
};

export type VerifyEngine = "Native WebCrypto" | "Policy-Pinned 14 KB WASM";

export type AuthStatus =
  | { kind: "unsigned" }
  | {
      kind: "inline-verified";
      iss: string;
      issuer: string;
      kid?: string;
      kidPrefixHex: string;
      keyRefKind: "iss-kid" | "key-hint";
      bindKind: 0x00 | 0x01;
      bindsSha256Hex?: string;
      alg: string;
      algId: number;
      algName: string;
      sigBytes: number;
      sigHexPreview: string;
      sigInputBytes: number;
      innerBodyBytes: number;
      engine: VerifyEngine;
    }
  | {
      kind: "inline-failed";
      iss: string;
      issuer: string;
      kid?: string;
      kidPrefixHex: string;
      keyRefKind: "iss-kid" | "key-hint";
      bindKind: 0x00 | 0x01;
      bindsSha256Hex?: string;
      alg: string;
      algId: number;
      algName: string;
      sigBytes: number;
      sigHexPreview: string;
      sigInputBytes: number;
      innerBodyBytes: number;
      engine?: VerifyEngine;
      reason: string;
    }
  | {
      kind: "hash-bucket-verified";
      iss: string;
      issuer: string;
      kid?: string;
      saltHex: string;
      prefix: string;
      hashHex: string;
      bucketUrl: string;
      bucketJwsHeader?: Record<string, unknown>;
      bucketPayload?: HashBucketPayload;
      bucketSigBytes?: number;
      engine: VerifyEngine;
      localDemoBucket?: boolean;
    }
  | {
      kind: "hash-bucket-offline";
      iss: string;
      issuer: string;
      saltHex: string;
      prefix: string;
      hashHex: string;
      bucketUrl: string;
      reason: string;
    }
  | {
      kind: "hash-bucket-failed";
      iss: string;
      issuer: string;
      kid?: string;
      saltHex: string;
      prefix: string;
      hashHex: string;
      bucketUrl: string;
      bucketJwsHeader?: Record<string, unknown>;
      bucketPayload?: HashBucketPayload;
      bucketSigBytes?: number;
      revoked?: boolean;
      expired?: boolean;
      localDemoBucket?: boolean;
      reason: string;
    };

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
  shlink?: ShlPayload;
  text: string;
  card: CardInfo | null;
  envelope: ParsedEnvelope | null;
  auth: AuthStatus;
}

export interface LoadOptions {
  fetchFn?: typeof fetch;
  jwks?: Jwks;
  publicKeyBytes?: Uint8Array;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  useWorker?: boolean;
}

export let lastCard: CardInfo | null = null;
export let lastText = "";
export let lastEnvelope: ParsedEnvelope | null = null;
export let lastAuth: AuthStatus = { kind: "unsigned" };
export let lastShlink: ShlPayload | undefined = undefined;
export let lastInnerRawBody: Uint8Array | null = null;

export const SAMPLE_CARDS = new Map(
  CARDS.map((c) => [c.name, { digits: c.card, cardBytes: c.cardBytes, bundleBytes: SAMPLES.find((s) => s.name === c.name)!.bytes }]),
);

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

const DEMO_HASH_BUCKET_RE = /^\.well-known\/shc2-hashes\/([0-9a-fA-F]{2,4})\.json$/;

/**
 * Local / Tailnet demo origin mapping helper:
 * In a browser, rewrites requests targeting `https://lab.smarthealth.cards/...` (or the current
 * `location.origin` when serving from localhost or Tailnet `*.ts.net`) to the current site root
 * (`new URL(relPath, new URL("../", location.href)).href`), so `.well-known/jwks.json`,
 * `.well-known/shc2-hashes/*.json`, `demo-shl/*.jwe`, `codecs/sha256/*.wasm`, and
 * `verify/ml-dsa-65.wasm` all load cleanly over `https://lab.smarthealth.cards/`, localhost, or
 * Tailnet HTTPS with zero CORS errors.
 *
 * For our demo origin's `.well-known/shc2-hashes/<prefix>.json`, if the static origin returns 404
 * and `localStorage` contains a bucket published by `/compose/` under `shc2-demo-bucket:<prefix>`,
 * returns that signed JWS bucket with `X-SHC2-Demo-Bucket: localStorage`. All external issuer URLs
 * pass through to `fetch()` untouched.
 */
export const demoFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  if (isBrowserHttp()) {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const demoPrefixes = Array.from(new Set([`${DEMO_ISSUER_URL}/`, `${location.origin}/`]));
    const matchedPrefix = demoPrefixes.find((p) => urlStr.startsWith(p));
    if (matchedPrefix) {
      const relPathWithQuery = urlStr.slice(matchedPrefix.length);
      const relPath = relPathWithQuery.split("?")[0]!;
      const mapped = new URL(relPathWithQuery, new URL("../", location.href)).href;
      const res = await fetch(mapped, init);
      if (res.status === 404 && typeof localStorage !== "undefined") {
        const match = DEMO_HASH_BUCKET_RE.exec(relPath);
        if (match) {
          const bucketPrefix = match[1]!.toLowerCase();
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
      return res;
    }
  }
  return fetch(input, init);
}) as typeof fetch;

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

/* ---------- Permissionless SHA-256 WASM codec loader ---------- */

/** In-memory cache of SHA-256 verified extension codec WASM binaries, keyed by lowercase hex digest. */
const extensionWasmCache = new Map<string, Uint8Array>();

async function loadWasmBySha256(
  digest: string,
  ext: ExtensionCodecEntry | undefined,
  fetchFn: typeof fetch,
  hasCustomFetch: boolean,
): Promise<Uint8Array> {
  const cached = extensionWasmCache.get(digest);
  if (cached) return cached;

  let wasm: Uint8Array;
  if (isBrowserHttp()) {
    const url = new URL(`../codecs/sha256/${digest}.wasm`, location.href).href;
    let res: Response;
    try {
      res = await fetchFn(url, { method: "GET" });
    } catch (e) {
      if (ext) {
        throw new CardError(`Could not fetch the ${ext.name} extension codec (${digest.slice(0, 12)}…): ${(e as Error).message}`);
      }
      throw new CardError(
        `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. Could not fetch ${url}: ${(e as Error).message}`,
      );
    }
    if (!res.ok) {
      if (ext) {
        throw new CardError(`Could not load the ${ext.name} extension codec (${digest.slice(0, 12)}…): server returned HTTP ${res.status}.`);
      }
      throw new CardError(
        `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. Server returned HTTP ${res.status} for ../codecs/sha256/${digest}.wasm, so this viewer cannot open this card.`,
      );
    }
    wasm = new Uint8Array(await res.arrayBuffer());
  } else if (ext) {
    const bunRuntime = (globalThis as { Bun?: { file: (path: URL) => { arrayBuffer: () => Promise<ArrayBuffer> } } }).Bun;
    if (!bunRuntime) {
      throw new CardError(`Cannot load extension codec ${ext.name} (${digest.slice(0, 12)}…) in this environment.`);
    }
    const fileUrl = new URL(`../../codecs/${ext.name}/${ext.name}.wasm`, import.meta.url);
    wasm = new Uint8Array(await bunRuntime.file(fileUrl).arrayBuffer());
  } else if (hasCustomFetch) {
    const url = `${DEMO_ISSUER_URL}/codecs/sha256/${digest}.wasm`;
    const res = await fetchFn(url, { method: "GET" });
    if (!res.ok) {
      throw new CardError(
        `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. Fetching the module returned HTTP ${res.status}.`,
      );
    }
    wasm = new Uint8Array(await res.arrayBuffer());
  } else {
    throw new CardError(
      `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. This viewer runs only its registered codecs and published extension codecs, so it cannot open this card.`,
    );
  }

  const actual = hex(await sha256(wasm));
  if (actual !== digest) {
    throw new CardError(
      `The ${ext?.name ?? "extension"} codec failed SHA-256 verification (expected ${digest.slice(0, 12)}…, got ${actual.slice(0, 12)}…). Refusing to run it.`,
    );
  }

  extensionWasmCache.set(digest, wasm);
  return wasm;
}

async function gunzipBytes(b64: string): Promise<Uint8Array> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The cycle-log codec, compiled once: the paste path encodes the lifted record with it and decodes the card. */
let cycleLog: Promise<WebAssembly.Module> | null = null;
export function codecModule(): Promise<WebAssembly.Module> {
  const c = CODECS.find((x) => x.name === "cycle-log");
  if (!c) return Promise.reject(new Error("the cycle-log codec is not registered with this viewer"));
  return (cycleLog ??= gunzipBytes(c.gz).then(compile));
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

async function gunzipBase64(b64: string): Promise<string> {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(stream).text();
}

export class NoSource extends Error {}
/** A fragment the viewer does not recognise. */
export class UnknownLink extends Error {}
/** The message for a card whose check fails: cut short or changed on the way. */
export const CHECK_FAILED = "This code or link is incomplete or was changed on the way, so the record cannot be trusted and is not shown. Scan the code again, or copy the whole link again.";

/** A QR card that could not be opened; the message says why in plain terms. */
export class CardError extends Error {
  auth?: AuthStatus;
  constructor(message: string, auth?: AuthStatus) {
    super(message);
    this.auth = auth;
  }
}

/* ---------- Cryptographic Inspection Helpers (Modes D, E, F) ---------- */

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function authAlgName(algId: number): string {
  if (algId === AUTH_ALG.ML_DSA_65) return "ML-DSA-65";
  if (algId === AUTH_ALG.ES256) return "ES256";
  if (algId === AUTH_ALG.ED25519) return "Ed25519";
  return `alg_id=0x${algId.toString(16).padStart(2, "0")}`;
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
    if (body.length === 2) throw new CardError(`The link has nothing after "${SCHEME}b/"; the text that holds the record is missing.`);
    try { return cardBytesFromText(SCHEME + body); }
    catch (e) {
      const m = (e as Error).message;
      if (/not base64url/.test(m)) throw new CardError(`The link must contain only letters, digits, "-" and "_" after "${SCHEME}b/", but this one has other characters. It may have been copied incompletely or changed by the program it passed through.`);
      throw new CardError(CHECK_FAILED);
    }
  }
  return digitsToBytes(body);
}

/** The text after "shc2:/" -> parsed v0.1/v0.2 envelope + raw card bytes. */
function readEnvelope(digits: string): { envelope: ParsedEnvelope; bytes: Uint8Array } {
  if (!digits) throw new CardError(`The code has nothing after "${"shc2:/"}"; the digits that hold the record are missing.`);
  let bytes: Uint8Array;
  try { bytes = cardText(digits); }
  catch (e) {
    if (e instanceof CardError) throw e;
    const m = (e as Error).message;
    if (/not a digit string/.test(m)) throw new CardError("The code must be digits only after \"shc2:/\", but this one contains other characters. It may have been copied incompletely or edited.");
    throw new CardError(CHECK_FAILED);
  }
  try { return { envelope: parseEnvelope(bytes), bytes }; }
  catch (e) {
    const m = (e as Error).message;
    if (/card check failed|card is too short/.test(m)) throw new CardError(CHECK_FAILED);
    if (/truncated codec reference/.test(m)) throw new CardError("The card is empty: it does not even say which codec reads it.");
    if (/truncated codec hash/.test(m)) throw new CardError("The card names its codec by a hash, but the hash is cut off. The code is incomplete.");
    if (/unsupported auth envelope|truncated .*auth|invalid auth|truncated key_ref|invalid key_ref|truncated inline-sig|inline signature/.test(m)) {
      throw new CardError(`The card's authentication envelope is damaged or uses an unsupported format (${m}).`);
    }
    throw new CardError("The card's codec number is malformed; the code is damaged.");
  }
}

/** What a codec failure means for the person holding the card. */
function codecFailure(name: string, e: unknown): string {
  if (e instanceof CodecError) {
    const said = e.message ? ` (codec message: ${e.message})` : "";
    switch (e.status) {
      case "MALFORMED": return `The ${name} codec could not read this card: it is damaged, cut off, or was not made for this codec${said}.`;
      case "UNSUPPORTED": return `This card uses a version or feature of ${name} that the codec shipped with this viewer does not support${said}.`;
      case "LIMIT": return `The record on this card would be larger than this viewer allows${said}.`;
      default: return `The viewer stopped the ${name} codec: ${e.message}.`;
    }
  }
  return `The ${name} codec failed while reading this card, which means the card is damaged or was not made for this codec.`;
}

/**
 * Full v0.2 loader returning bundle, optional 1A SHLink, auth verification state, and card metadata.
 * Enforces verify-before-decode for Mode D inline signatures and online verification for Mode E hash buckets.
 */
export async function loadRecord(
  source: Source = sourceFromLocation(location),
  opts: LoadOptions = {},
): Promise<LoadedRecord> {
  lastCard = null;
  lastText = "";
  lastEnvelope = null;
  lastAuth = { kind: "unsigned" };
  lastShlink = undefined;
  lastInnerRawBody = null;

  switch (source.kind) {
    case "sample": {
      const s = SAMPLES.find((x) => x.name === source.name);
      if (!s) throw new Error(`No sample named "${source.name}". Available: ${SAMPLES.map((x) => x.name).join(", ")}.`);
      lastText = await gunzipBase64(s.gz);
      const bundle = JSON.parse(lastText);
      return { bundle, text: lastText, card: null, envelope: null, auth: lastAuth };
    }
    case "json": {
      let b: any;
      try { b = JSON.parse(source.text); } catch (e) { throw new Error(`Not valid JSON: ${(e as Error).message}`); }
      if (b?.resourceType !== "Bundle") throw new Error(`Expected a FHIR Bundle; got resourceType "${b?.resourceType ?? "none"}".`);
      return { bundle: b, text: source.text, card: null, envelope: null, auth: lastAuth };
    }
    case "shc2": {
      const { envelope, bytes } = readEnvelope(source.digits);
      const fetchFn = opts.fetchFn ?? demoFetch;
      let authStatus: AuthStatus = { kind: "unsigned" };

      // -----------------------------------------------------------------------
      // VERIFY-BEFORE-DECODE: Authenticate outer v0.2 envelope before WASM runs!
      // -----------------------------------------------------------------------
      if (envelope.auth.kind === "inline-sig") {
        const inlineAuth = envelope.auth;
        const algName = authAlgName(inlineAuth.algId);
        const kidPrefixHex =
          inlineAuth.keyRef.kind === "iss-kid"
            ? hex(inlineAuth.keyRef.kidPrefix)
            : hex(inlineAuth.keyRef.hint);
        const defaultIss = inlineAuth.keyRef.kind === "iss-kid" ? inlineAuth.keyRef.iss : "unknown issuer";
        const bindKind: 0x00 | 0x01 = inlineAuth.bindsSha256 ? AUTH_BIND_PREVIEW_SHA256 : AUTH_BIND_NONE;
        const bindsSha256Hex = inlineAuth.bindsSha256 ? hex(inlineAuth.bindsSha256) : undefined;
        const inlineBase = {
          iss: defaultIss,
          issuer: defaultIss,
          kidPrefixHex,
          keyRefKind: inlineAuth.keyRef.kind,
          bindKind,
          ...(bindsSha256Hex ? { bindsSha256Hex } : {}),
          alg: algName,
          algId: inlineAuth.algId,
          algName,
          sigBytes: inlineAuth.sig.length,
          sigHexPreview: sigHexPreview(inlineAuth.sig, 24),
          sigInputBytes: inlineAuth.sigInput.length,
          innerBodyBytes: envelope.inner.rawBody.length,
        };

        let verCfg: { wasmBytes?: Uint8Array; engine: VerifyEngine };
        try {
          verCfg = await resolveVerifierConfig({
            wasmBytes: opts.wasmBytes,
            forceWasm: opts.forceWasm,
            fetchFn,
          });
        } catch (e) {
          const reason = (e as Error).message;
          throw new CardError(
            `ML-DSA-65 signature verification could not initialize (${reason}) — codec was NOT executed (verify-before-decode).`,
            { kind: "inline-failed", ...inlineBase, reason },
          );
        }

        let res;
        try {
          res = await verifyCardInline(envelope, {
            fetchFn,
            jwks: opts.jwks,
            publicKeyBytes: opts.publicKeyBytes,
            wasmBytes: verCfg.wasmBytes,
            forceWasm: opts.forceWasm,
          });
        } catch (e) {
          const reason = (e as Error).message;
          throw new CardError(
            `ML-DSA-65 signature verification failed (${reason}) — codec was NOT executed (verify-before-decode).`,
            { kind: "inline-failed", ...inlineBase, engine: verCfg.engine, reason },
          );
        }

        const resolvedIss = res.iss ?? defaultIss;
        if (!res.valid) {
          const reason = res.reason ?? "card was tampered or key is untrusted";
          throw new CardError(
            `ML-DSA-65 signature verification failed (${reason}) — codec was NOT executed (verify-before-decode).`,
            {
              kind: "inline-failed",
              ...inlineBase,
              iss: resolvedIss,
              issuer: resolvedIss,
              kid: res.kid,
              engine: verCfg.engine,
              reason,
            },
          );
        }

        authStatus = {
          kind: "inline-verified",
          ...inlineBase,
          iss: resolvedIss,
          issuer: resolvedIss,
          kid: res.kid,
          engine: verCfg.engine,
        };
      } else if (envelope.auth.kind === "hash-bucket") {
        const saltHex = hex(envelope.auth.salt);
        const expectedHashHex = hex(await computeSaltedCardHash(envelope.auth.salt, envelope.inner.rawBody));
        const expectedPrefix4 = expectedHashHex.slice(0, 4);
        const baseIssUrl = normalizeIssUrl(envelope.auth.iss);
        let usedLocalDemoBucket = false;
        let capturedBucketUrl: string | undefined;
        let capturedBucketJwsHeader: Record<string, unknown> | undefined;
        let capturedBucketPayload: HashBucketPayload | undefined;
        let capturedBucketSigBytes: number | undefined;
        const trackingFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          const r = await fetchFn(input, init);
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
        try {
          const verCfg = await resolveVerifierConfig({
            wasmBytes: opts.wasmBytes,
            forceWasm: opts.forceWasm,
            fetchFn,
          });
          let res = await verifyCardOnlineHashBucket(envelope, {
            fetchFn: trackingFetch,
            prefixLen: 4,
            jwks: opts.jwks,
            wasmBytes: verCfg.wasmBytes,
            forceWasm: opts.forceWasm,
          });
          // Fallback to 1-byte (2-hex) bucket layout if issuer returns HTTP 404 for 2-byte prefix
          if (!res.valid && res.reason?.includes("HTTP 404")) {
            const fallback = await verifyCardOnlineHashBucket(envelope, {
              fetchFn: trackingFetch,
              prefixLen: 2,
              jwks: opts.jwks,
              wasmBytes: verCfg.wasmBytes,
              forceWasm: opts.forceWasm,
            });
            if (fallback.valid || !fallback.reason?.includes("HTTP 404")) {
              res = fallback;
            }
          }

          const finalPrefix = res.prefix || expectedPrefix4;
          const finalHashHex = res.hashHex || expectedHashHex;
          const finalIssuer = res.iss ?? envelope.auth.iss;
          const bucketUrl = capturedBucketUrl ?? `${baseIssUrl}/.well-known/shc2-hashes/${finalPrefix}.json`;
          const bucketPayload = res.payload ?? capturedBucketPayload;

          if (res.valid) {
            authStatus = {
              kind: "hash-bucket-verified",
              iss: finalIssuer,
              issuer: finalIssuer,
              kid: res.kid,
              saltHex,
              prefix: finalPrefix,
              hashHex: finalHashHex,
              bucketUrl,
              bucketJwsHeader: capturedBucketJwsHeader,
              bucketPayload,
              bucketSigBytes: capturedBucketSigBytes,
              engine: verCfg.engine,
              ...(usedLocalDemoBucket ? { localDemoBucket: true } : {}),
            };
          } else {
            authStatus = {
              kind: "hash-bucket-failed",
              iss: finalIssuer,
              issuer: finalIssuer,
              kid: res.kid,
              saltHex,
              prefix: finalPrefix,
              hashHex: finalHashHex,
              bucketUrl,
              bucketJwsHeader: capturedBucketJwsHeader,
              bucketPayload,
              bucketSigBytes: capturedBucketSigBytes,
              revoked: res.revoked,
              expired: res.expired,
              ...(usedLocalDemoBucket ? { localDemoBucket: true } : {}),
              reason: res.reason ?? "Hash bucket verification failed",
            };
          }
        } catch (e) {
          authStatus = {
            kind: "hash-bucket-offline",
            iss: envelope.auth.iss,
            issuer: envelope.auth.iss,
            saltHex,
            prefix: expectedPrefix4,
            hashHex: expectedHashHex,
            bucketUrl: `${baseIssUrl}/.well-known/shc2-hashes/${expectedPrefix4}.json`,
            reason: (e as Error).message,
          };
        }
      }

      // -----------------------------------------------------------------------
      // Resolve codec WASM & run single-pass execution
      // -----------------------------------------------------------------------
      const decoded = await decodeInnerCard(envelope.inner, {
        fetchFn,
        hasCustomFetch: Boolean(opts.fetchFn),
        useWorker: opts.useWorker,
      });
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

/** Maximum compressed inner payload size for SHL-hosted `application/shc2` cards (4 MiB, above 4 KiB QR ceiling). */
const SHL_MAX_INPUT_BYTES = 4 * 1024 * 1024;

/**
 * Executes a CODEC-ABI v0.2 WASM codec on an SHL-hosted `application/shc2` inner payload that
 * exceeds the 4 KiB QR physical ceiling, enforcing all CODEC-ABI v0.2 safety rails
 * (`auditWasm`, zero imports, no start section, 64 MiB memory cap, 16 MiB output cap).
 */
async function runLargeShlCodec(wasm: Uint8Array, input: Uint8Array, maxInputBytes: number): Promise<CodecRun> {
  const refuse = (message: string): never => { throw new CodecError("HOST", message); };
  if (wasm.length > LIMITS.moduleBytes) refuse("codec module is too large");
  if (input.length > maxInputBytes) refuse(`remote SHC2 input exceeds ${maxInputBytes} byte limit`);
  let audit;
  try {
    audit = auditWasm(wasm, { mode: "codec", maxModuleBytes: LIMITS.moduleBytes });
  } catch (e) {
    refuse(`codec module is malformed: ${(e as Error).message}`);
  }
  if (audit!.violations.length > 0) {
    refuse(`codec failed static audit: ${audit!.violations[0]}`);
  }
  const module = await WebAssembly.compile(wasm);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) refuse(`codec declares imports (${imports.map((i) => `${i.module}.${i.name}`).join(", ")})`);
  if (hasStartSection(wasm)) refuse("codec has a start function");

  const { exports } = await WebAssembly.instantiate(module, {});
  const memory = exports.memory as WebAssembly.Memory;
  const alloc = exports.shc_alloc as (len: number) => number;
  const decode = exports.shc_decode as (ptr: number, len: number) => number;
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function" || typeof decode !== "function") {
    refuse("codec does not export memory, shc_alloc and shc_decode");
  }

  const started = performance.now();
  const ptr = alloc(input.length) >>> 0;
  if (ptr === 0) throw new CodecError("LIMIT", "codec could not allocate space for the input");
  if (ptr + input.length > memory.buffer.byteLength) refuse("codec returned a bad allocation");
  new Uint8Array(memory.buffer, ptr, input.length).set(input);
  const record = decode(ptr, input.length) >>> 0;
  const milliseconds = performance.now() - started;

  const memoryBytes = memory.buffer.byteLength;
  if (memoryBytes > LIMITS.memoryBytes) refuse("codec exceeded the memory limit");
  if (record + 12 > memoryBytes) refuse("codec returned a bad result record");
  const view = new DataView(memory.buffer);
  const status = view.getInt32(record, true);
  const outPtr = view.getUint32(record + 4, true);
  const outLen = view.getUint32(record + 8, true);
  if (outLen > LIMITS.outputBytes || outPtr + outLen > memoryBytes) refuse("codec returned a bad output range");
  const text = utf8Decoder.decode(new Uint8Array(memory.buffer, outPtr, outLen));
  if (status !== 0) {
    throw new CodecError(STATUS[status] && status > 0 ? (STATUS[status] as Exclude<Status, "OK">) : "HOST", text);
  }
  const { bundle, shlink } = parseDecodedOutput(text);
  const info = typeof exports.shc_info === "function" ? await readCodecInfo(module) : undefined;
  const result: CodecRun = { bundle, shlink, text, outputBytes: outLen, memoryBytes, milliseconds };
  if (info !== undefined) result.info = info;
  return result;
}

/** Shared codec resolution & execution (registered offline codecs OR SHA-256 extensions). */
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
  let isExtension = false;

  if ("id" in card.codec) {
    const id = card.codec.id;
    const codec = CODECS.find((c) => c.id === id);
    if (!codec) {
      throw new CardError(
        `This card needs codec number ${id}, which is not registered with this viewer (it has ${CODECS.map((c) => `number ${c.id}, ${c.name}`).join("; ")}).`,
      );
    }
    codecId = codec.id;
    fallbackCodecName = codec.name;
    codecSha256 = codec.sha256;
    wasm = await gunzipBytes(codec.gz);
  } else {
    const digest = hex(card.codec.sha256);
    const codec = CODECS.find((c) => c.sha256 === digest);
    if (codec) {
      codecId = codec.id;
      fallbackCodecName = codec.name;
      codecSha256 = codec.sha256;
      wasm = await gunzipBytes(codec.gz);
    } else {
      const ext = EXTENSIONS.find((e) => e.sha256 === digest);
      codecId = null;
      fallbackCodecName = ext?.name ?? `sha256:${digest.slice(0, 12)}`;
      codecSha256 = digest;
      isExtension = true;
      wasm = await loadWasmBySha256(digest, ext, opts.fetchFn, opts.hasCustomFetch);
    }
  }

  const useWorker = opts.useWorker ?? (isBrowserHttp() && isExtension);
  let run: CodecRun;
  try {
    if (opts.maxInputBytes && opts.maxInputBytes > LIMITS.inputBytes && card.input.length > LIMITS.inputBytes) {
      run = await runLargeShlCodec(wasm, card.input, opts.maxInputBytes);
    } else {
      run = useWorker
        ? await runCodecIsolated(wasm, card.input, { timeoutMs: 2000 })
        : await runCodec(wasm, card.input);
    }
  } catch (e) {
    throw new CardError(codecFailure(fallbackCodecName, e));
  }

  const codecName = run.info?.name ?? fallbackCodecName;
  return { run, codecId, codecName, codecSha256 };
}

/** Backward-compatible loader returning the decoded FHIR Bundle (or `null` for SHLink-only 1A cards). */
export async function loadBundle(
  source: Source = sourceFromLocation(location),
  opts?: LoadOptions,
): Promise<any> {
  const rec = await loadRecord(source, opts);
  return rec.bundle;
}

/* ---------- 1A Embedded SHLink Resolution + Self-Hosted Mode D application/shc2 Verification ---------- */

export interface RemoteShc2Info {
  valid: boolean;
  /** True when the ML-DSA-65 cryptographic signature verified (even if `binds_sha256` mismatched). */
  sigValid: boolean;
  algId: number;
  algName: string;
  keyRefKind: "iss-kid" | "key-hint";
  kidPrefixHex: string;
  bindKind: 0x00 | 0x01;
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

export interface UnboundRemoteCard {
  bundle: any;
  text: string;
  remoteCodecName: string;
  remoteCodecId: number | null;
  remoteCodecSha256: string;
}

export interface ResolvedShlinkResult {
  resolution: ShlResolution;
  bundles: any[];
  primaryBundle: any | null;
  primaryText: string;
  /** Mode D envelope & verification state for a resolved `application/shc2` file (valid OR failed). */
  remoteShc2: RemoteShc2Info | null;
  /** Non-null ONLY when the remote Mode D `application/shc2` card passed signature AND preview-binding checks. */
  verifiedShc2: RemoteShc2Info | null;
  /** Present when ML-DSA-65 signature verified (`sigValid: true`) but `binds_sha256` did not match the offline QR preview. */
  unboundRemote?: UnboundRemoteCard;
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
  innerRawBody?: Uint8Array | null;
  expectedBindsSha256?: Uint8Array;
  passcode?: string;
  wasmBytes?: Uint8Array;
  forceWasm?: boolean;
  useWorker?: boolean;
}

/**
 * Fetches & decrypts an embedded 1A SMART Health Link (`A256GCM` JWE).
 * Prefers self-hosted `application/shc2` (verifying Mode D `ML-DSA-65` + `binds_sha256` BEFORE
 * running any codec WASM), with fallback to plain `application/fhir+json` for unsigned SHLinks.
 */
export async function resolveAndVerifyShlink(
  shlink: ShlPayload,
  opts: ResolveAndVerifyShlinkOptions = {},
): Promise<ResolvedShlinkResult> {
  const fetchFn = opts.fetchFn ?? demoFetch;
  const resolution = await resolveShl(shlink, {
    fetchFn,
    passcode: opts.passcode,
    recipient: "SMART Health Cards Lab Viewer",
  });

  // Prefer self-hosted `application/shc2` over plain `application/fhir+json` (Manifest + Direct spec).
  const shc2File = resolution.files.find((f) => f.kind === "shc2");
  if (shc2File && shc2File.kind === "shc2") {
    const env = parseEnvelope(shc2File.cardBytes);
    const expectedBindsBytes =
      opts.expectedBindsSha256 ??
      (opts.innerRawBody ? await computePreviewBinding(opts.innerRawBody) : undefined);
    const expectedBindsSha256Hex = expectedBindsBytes ? hex(expectedBindsBytes) : undefined;

    if (env.auth.kind === "inline-sig") {
      const inlineAuth = env.auth;
      const algName = authAlgName(inlineAuth.algId);
      const kidPrefixHex =
        inlineAuth.keyRef.kind === "iss-kid"
          ? hex(inlineAuth.keyRef.kidPrefix)
          : hex(inlineAuth.keyRef.hint);
      const defaultIssuer = inlineAuth.keyRef.kind === "iss-kid" ? inlineAuth.keyRef.iss : undefined;
      const bindKind: 0x00 | 0x01 = inlineAuth.bindsSha256 ? AUTH_BIND_PREVIEW_SHA256 : AUTH_BIND_NONE;
      const bindsSha256Hex = inlineAuth.bindsSha256 ? hex(inlineAuth.bindsSha256) : undefined;

      const baseInfo = {
        algId: inlineAuth.algId,
        algName,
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

      let engine: VerifyEngine | null = null;
      let verCfg: { wasmBytes?: Uint8Array; engine: VerifyEngine };
      try {
        verCfg = await resolveVerifierConfig({
          wasmBytes: opts.wasmBytes,
          forceWasm: opts.forceWasm,
          fetchFn,
        });
        engine = verCfg.engine;
      } catch (e) {
        const remoteShc2: RemoteShc2Info = {
          ...baseInfo,
          valid: false,
          sigValid: false,
          engine: null,
          reason: `ML-DSA-65 verifier could not initialize: ${(e as Error).message}`,
        };
        return {
          resolution,
          bundles: [],
          primaryBundle: null,
          primaryText: "",
          remoteShc2,
          verifiedShc2: null,
          engine: null,
          shc2RawBytes: shc2File.cardBytes,
          jweHeader: shc2File.jweHeader,
        };
      }

      // VERIFY-BEFORE-DECODE: verify ML-DSA-65 signature + binds_sha256 BEFORE running any codec WASM!
      let verRes;
      try {
        verRes = await verifyCardInline(env, {
          fetchFn,
          jwks: opts.jwks,
          expectedBindsSha256: expectedBindsBytes,
          wasmBytes: verCfg.wasmBytes,
          forceWasm: opts.forceWasm,
        });
      } catch (e) {
        const remoteShc2: RemoteShc2Info = {
          ...baseInfo,
          valid: false,
          sigValid: false,
          engine,
          reason: (e as Error).message,
        };
        return {
          resolution,
          bundles: [],
          primaryBundle: null,
          primaryText: "",
          remoteShc2,
          verifiedShc2: null,
          engine,
          shc2RawBytes: shc2File.cardBytes,
          jweHeader: shc2File.jweHeader,
        };
      }

      const remoteShc2: RemoteShc2Info = {
        ...baseInfo,
        valid: verRes.valid,
        sigValid: verRes.sigValid,
        issuer: verRes.iss ?? defaultIssuer,
        kid: verRes.kid,
        bindsSha256Hex: verRes.bindsSha256Hex ?? bindsSha256Hex,
        expectedBindsSha256Hex: verRes.expectedBindsSha256Hex ?? expectedBindsSha256Hex,
        previewBound: verRes.previewBound,
        engine,
        ...(verRes.reason ? { reason: verRes.reason } : {}),
      };

      // Invalid cryptographic signature -> refuse WITHOUT executing codec WASM.
      if (!verRes.sigValid) {
        return {
          resolution,
          bundles: [],
          primaryBundle: null,
          primaryText: "",
          remoteShc2,
          verifiedShc2: null,
          engine,
          shc2RawBytes: shc2File.cardBytes,
          jweHeader: shc2File.jweHeader,
        };
      }

      // ML-DSA-65 signature is cryptographically valid! Decode inner card via viewer's WASM codec runner.
      const decoded = await decodeInnerCard(env.inner, {
        fetchFn,
        hasCustomFetch: Boolean(opts.fetchFn),
        useWorker: opts.useWorker,
        maxInputBytes: SHL_MAX_INPUT_BYTES,
      });

      // Valid ML-DSA-65 signature, but preview binding mismatched / absent -> expose unboundRemote escape hatch.
      if (!verRes.valid && verRes.previewBound === false) {
        const unboundRemote: UnboundRemoteCard | undefined =
          decoded.run.bundle?.resourceType === "Bundle"
            ? {
                bundle: decoded.run.bundle,
                text: decoded.run.text,
                remoteCodecName: decoded.codecName,
                remoteCodecId: decoded.codecId,
                remoteCodecSha256: decoded.codecSha256,
              }
            : undefined;
        return {
          resolution,
          bundles: [],
          primaryBundle: null,
          primaryText: "",
          remoteShc2,
          verifiedShc2: null,
          unboundRemote,
          engine,
          shc2RawBytes: shc2File.cardBytes,
          jweHeader: shc2File.jweHeader,
          remoteCodecName: decoded.codecName,
          remoteCodecId: decoded.codecId,
          remoteCodecSha256: decoded.codecSha256,
        };
      }

      const primaryBundle = decoded.run.bundle ?? null;
      const primaryText = primaryBundle ? decoded.run.text : "";
      const bundles = primaryBundle ? [primaryBundle] : [];

      return {
        resolution,
        bundles,
        primaryBundle,
        primaryText,
        remoteShc2,
        verifiedShc2: verRes.valid ? remoteShc2 : null,
        engine,
        shc2RawBytes: shc2File.cardBytes,
        jweHeader: shc2File.jweHeader,
        remoteCodecName: decoded.codecName,
        remoteCodecId: decoded.codecId,
        remoteCodecSha256: decoded.codecSha256,
      };
    }

    // Unsigned `application/shc2` card inside SHL
    const decoded = await decodeInnerCard(env.inner, {
      fetchFn,
      hasCustomFetch: Boolean(opts.fetchFn),
      useWorker: opts.useWorker,
      maxInputBytes: SHL_MAX_INPUT_BYTES,
    });
    const primaryBundle = decoded.run.bundle ?? null;
    const primaryText = primaryBundle ? decoded.run.text : "";
    return {
      resolution,
      bundles: primaryBundle ? [primaryBundle] : [],
      primaryBundle,
      primaryText,
      remoteShc2: null,
      verifiedShc2: null,
      engine: null,
      shc2RawBytes: shc2File.cardBytes,
      jweHeader: shc2File.jweHeader,
      remoteCodecName: decoded.codecName,
      remoteCodecId: decoded.codecId,
      remoteCodecSha256: decoded.codecSha256,
    };
  }

  // Fallback: plain `application/fhir+json` FHIR Bundle for unsigned SHLinks
  const fhirFile = resolution.files.find((f) => f.kind === "fhir");
  if (fhirFile && fhirFile.kind === "fhir") {
    const primaryBundle = fhirFile.bundle;
    const primaryText = JSON.stringify(primaryBundle);
    return {
      resolution,
      bundles: [...resolution.fhirBundles],
      primaryBundle,
      primaryText,
      remoteShc2: null,
      verifiedShc2: null,
      engine: null,
      jweHeader: fhirFile.jweHeader,
    };
  }

  return {
    resolution,
    bundles: [],
    primaryBundle: null,
    primaryText: "",
    remoteShc2: null,
    verifiedShc2: null,
    engine: null,
    jweHeader: resolution.rawFiles[0]?.jweHeader,
  };
}

/** Alias for `resolveAndVerifyShlink`. */
export const resolveEmbeddedShlink = resolveAndVerifyShlink;
