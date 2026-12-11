/**
 * load.ts — Top-level input coordinator for the SHC vNext viewer (Protocol v0.2).
 *
 * Coordinates:
 *  - `loadFromText` / `loadFromCard` / `loadFromBytes` / `loadRecord` / `loadBundle`
 *  - On-demand codec WASM loading via `WasmModuleCache` (SHA-256 pin verification,
 *    static `auditWasm(..., { mode: "codec" })`, and in-flight fetch deduplication)
 *  - Isolated Web Worker execution (`runCodecInWorker`) for all browser codec runs
 *  - Pre-decode authentication verification (`auth-check.ts`) and embedded SHL resolution (`shl-resolve.ts`)
 *
 * Stateless: all loaded metadata (`bundle`, `shlink`, `text`, `card`, `envelope`, `auth`,
 * `innerRawBody`) is returned cleanly on `LoadedRecord` with zero mutable module globals.
 */
import { SAMPLES } from "./data.ts";
import { CODEC_PINS, CODECS } from "./data.ts";
import { CARDS } from "./data.ts";
import { GENERIC_CARDS, type GenericCardEntry } from "./data.ts";
import { EXTENSIONS, type ExtensionCodecEntry, type ExtensionSampleEntry } from "./data.ts";
import {
  DEMO_CARDS,
  DEMO_ISSUER,
  DEMO_ISSUER_ES384_KID,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  DEMO_JWKS,
  MERKLE_CONFIG,
  type DemoCardItem,
  type DemoCardKind,
} from "./data.ts";
import { cardBytesFromText, digitsToBytes, SCHEME } from "../../../src/transport.ts";
import {
  CHECK_BYTES,
  isMerkleCard,
  MERKLE_CODEC_ID,
  packInnerBody,
  type Card,
  type ParsedEnvelope,
} from "../../../src/card.ts";
import {
  canDecodeWithoutWasm,
  CodecError,
  decodeRawBytes,
  hex,
  LIMITS,
  MERKLE_CODEC_INFO,
  runCodec,
  type CodecInfo,
  type CodecRun,
  type EmbeddedLink,
} from "../../../src/host.ts";
import { MerkleObjectFetcher } from "../../../src/merkle-store.ts";
import {
  getMerkleDecoder,
  parseMerkleCardHeader,
  type MerkleWasmDecoder,
  type MerkleWasmLoadOptions,
} from "../../../src/merkle-wasm.ts";
import {
  canUseMerkleWorker,
  decodeMerkleCardInWorker,
  getMerkleWorkerClient,
  type MerkleWorkerClient,
  type MerkleWorkerProgress,
} from "../../../src/merkle-worker.ts";
import { runCodecInWorker } from "../../../src/worker-host.ts";
import type { Jwks } from "../../../src/auth.ts";
import {
  WasmModuleCache,
  type VerifiedWasmSource,
  type WasmProgressCallback,
} from "../../../src/wasm-loader.ts";
import {
  BIND_NONE,
  BIND_TO_CARD,
  CardError,
  CHECK_FAILED,
  checkHashListedEnvelope,
  checkInlineSignedEnvelope,
  clearVerifierWasmCache,
  DEFAULT_ALLOWED_BUCKET_ALGS,
  DEFAULT_ALLOWED_INLINE_ALGS,
  DEFAULT_ALLOWED_LINKED_ALGS,
  displayIssuer,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SIGNED,
  ES384_VERIFIED_DETAIL,
  hasNativeMlDsa65,
  loadVerifierWasm,
  ML_DSA_65_VERIFIED_DETAIL,
  parseEnvelopeChecked,
  UNSIGNED_AUTH,
  type AuthStatus,
  type CardAuth,
  type HashListedAuthStatus,
  type HashListedEnvelopeMeta,
  type LinkedTrustKind,
  type LinkedTrustStatus,
  type RemoteShc2Info,
  type SignedAuthStatus,
  type SignedEnvelopeMeta,
  type TrustLevel,
  type VerifyEngine,
} from "./auth-check.ts";
import {
  listRootRedirectAliases,
  lookupSampleNameForBytes,
  resolveCardAlias,
  type MatchedSampleInfo,
  type ResolvedCardAlias,
} from "./aliases.ts";
import {
  createDemoFetch,
  demoFetch,
  isSyntheticPlaceholderShlink,
  readShlPasscode,
  resolveAndVerifyShlink,
  resolveEmbeddedShlink,
  type DecodedInnerCard,
  type MerkleDecodeTelemetry,
  type ResolveAndVerifyShlinkOptions,
  type ResolvedLinkedFile,
  type ResolvedShlinkResult,
} from "./shl-resolve.ts";
import {
  formatRetiredLegacyCodecError,
  LEGACY_DEMO_CARD_MAP,
  lookupLegacyDemoCard,
  lookupRetiredLegacyCodec,
  resolveEquivalentMerkleCard,
  RETIRED_LEGACY_CODECS,
  type LegacyDemoCardEntry,
  type LegacyDemoTargetKind,
  type RetiredLegacyCodecInfo,
} from "./legacy-demo-shim.ts";
import type { LegacyUpgradeInfo } from "./types.ts";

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
  ES384_VERIFIED_DETAIL,
  ML_DSA_65_VERIFIED_DETAIL,
  UNSIGNED_AUTH,
  CHECK_FAILED,
  CardError,
  displayIssuer,
  hasNativeMlDsa65,
  loadVerifierWasm,
  clearVerifierWasmCache,
  parseEnvelopeChecked,
  createDemoFetch,
  demoFetch,
  isSyntheticPlaceholderShlink,
  readShlPasscode,
  resolveAndVerifyShlink,
  resolveEmbeddedShlink,
  listRootRedirectAliases,
  lookupSampleNameForBytes,
  resolveCardAlias,
  type MatchedSampleInfo,
  type ResolvedCardAlias,
  type GenericCardEntry,
  type ExtensionCodecEntry,
  type ExtensionSampleEntry,
  type DemoCardItem,
  type DemoCardKind,
  type EmbeddedLink,
  type VerifyEngine,
  type TrustLevel,
  type SignedEnvelopeMeta,
  type HashListedEnvelopeMeta,
  type HashListedAuthStatus,
  type SignedAuthStatus,
  type AuthStatus,
  type CardAuth,
  type RemoteShc2Info,
  type LinkedTrustKind,
  type LinkedTrustStatus,
  type ResolvedLinkedFile,
  type ResolvedShlinkResult,
  type ResolveAndVerifyShlinkOptions,
  type MerkleDecodeTelemetry,
  LEGACY_DEMO_CARD_MAP,
  RETIRED_LEGACY_CODECS,
  type LegacyDemoCardEntry,
  type LegacyDemoTargetKind,
  type LegacyUpgradeInfo,
  type RetiredLegacyCodecInfo,
};

/** Metadata describing a decoded SHC2 card. */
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
  merkle?: MerkleDecodeTelemetry;
}

/** Complete, self-contained return value for every viewer load operation. */
export interface LoadedRecord {
  bundle: any | null;
  shlink?: EmbeddedLink;
  text: string;
  card: CardInfo | null;
  envelope: ParsedEnvelope | null;
  auth: AuthStatus;
  innerRawBody: Uint8Array | null;
  legacyUpgrade?: LegacyUpgradeInfo;
}

export type LoadStage =
  | "parsing"
  | "verifying-auth"
  | "downloading-codec"
  | "verifying-codec"
  | "compiling-codec"
  | "hydrating-packs"
  | "decoding";

export interface LoadProgress {
  stage: LoadStage;
  label: string;
  detail?: string;
  codecName?: string;
  cardBytes?: number;
  loadedBytes?: number;
  totalBytes?: number | null;
  /** 0–100 determinate progress percentage, or null when transfer length is unknown. */
  percent: number | null;
  hasAuth?: boolean;
  fromCache?: boolean;
  /** True when loading via the unified Merkle v1 Worker + MKV1 packs pipeline. */
  isMerkle?: boolean;
  /** Compact live sub-label shown alongside the active checklist step (e.g. "11/14 packs"). */
  stepSub?: string;
}

export type LoadProgressCallback = (progress: LoadProgress) => void;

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
  onProgress?: LoadProgressCallback;
}

export function formatTransferBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  if (bytes >= 10_000) return `${Math.round(bytes / 1_000)} KB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function formatTransferRatio(loadedBytes: number, totalBytes: number | null): string {
  if (totalBytes !== null && totalBytes > 0) {
    if (totalBytes >= 1_000_000) {
      return `${(loadedBytes / 1_000_000).toFixed(2)} / ${(totalBytes / 1_000_000).toFixed(2)} MB`;
    }
    if (totalBytes >= 10_000) {
      return `${Math.round(loadedBytes / 1_000)} / ${Math.round(totalBytes / 1_000)} KB`;
    }
    return `${formatTransferBytes(loadedBytes)} / ${formatTransferBytes(totalBytes)}`;
  }
  return formatTransferBytes(loadedBytes);
}

export const SAMPLE_CARDS = new Map(
  CARDS.map((c) => [
    c.name,
    { digits: c.card, cardBytes: c.cardBytes, bundleBytes: SAMPLES.find((s) => s.name === c.name)!.bytes },
  ]),
);

export const SAMPLE_LIST: { name: string; title: string }[] = SAMPLES.map(({ name, title }) => ({ name, title }));

export type Source =
  | { kind: "alias"; name: string }
  | { kind: "sample"; name: string }
  | { kind: "json"; text: string }
  | { kind: "shc2"; digits: string }
  /** a fragment that is none of the above: said so, rather than silently showing the index */
  | { kind: "unknown"; fragment: string }
  | { kind: "none" };

/** Read the source named by the URL fragment (or query string). */
export function sourceFromLocation(loc: { hash: string; search: string } = location): Source {
  let frag = loc.hash.replace(/^#/, "");
  try {
    frag = decodeURIComponent(frag);
  } catch {
    /* keep it as typed; a malformed escape is reported below */
  }
  if (frag.startsWith("shc2:/")) return { kind: "shc2", digits: frag.slice("shc2:/".length) };
  const params = new URLSearchParams(frag.includes("=") ? frag : loc.search);
  const name = params.get("sample");
  if (name) return { kind: "sample", name };
  const trimmed = frag.trim();
  if (trimmed) {
    if (resolveCardAlias(trimmed)) return { kind: "alias", name: trimmed };
    return { kind: "unknown", fragment: frag };
  }
  return { kind: "none" };
}

export class NoSource extends Error {}
/** A fragment the viewer does not recognise. */
export class UnknownLink extends Error {}

/* ---------- Unified Merkle-v1 Single Decoder WASM + Content-Addressed Object Fetcher ---------- */

let sharedMerkleFetcher: MerkleObjectFetcher | null = null;

function resolveMerkleDecoderUrl(): string {
  if (typeof location !== "undefined" && /^https?:/.test(location.href)) {
    return new URL(MERKLE_CONFIG.decodeWasmUrl || "../wasm/shc2-merkle-decode.wasm", location.href).href;
  }
  return MERKLE_CONFIG.decodeWasmUrl || "../wasm/shc2-merkle-decode.wasm";
}

function resolveMerkleMirrorUrls(): string[] {
  if (typeof location !== "undefined" && /^https?:/.test(location.href)) {
    const packsBase = new URL("../packs", location.href).href.replace(/\/+$/, "");
    const wellKnownBase = new URL("../.well-known/shc2-packs", location.href).href.replace(/\/+$/, "");
    return [wellKnownBase, packsBase];
  }
  return [`${DEMO_ISSUER_URL}/.well-known/shc2-packs`, `${DEMO_ISSUER_URL}/packs`];
}

export function getViewerMerkleFetcher(fetchFn?: typeof fetch): MerkleObjectFetcher {
  if (fetchFn && fetchFn !== demoFetch) {
    return new MerkleObjectFetcher({
      mirrors: resolveMerkleMirrorUrls(),
      fetchFn,
      enableBrowserCache: isBrowserHttp(),
      localDir: isBrowserHttp() ? undefined : "web/generated/packs/objects",
    });
  }
  if (!sharedMerkleFetcher) {
    sharedMerkleFetcher = new MerkleObjectFetcher({
      mirrors: resolveMerkleMirrorUrls(),
      fetchFn: demoFetch,
      enableBrowserCache: isBrowserHttp(),
      localDir: isBrowserHttp() ? undefined : "web/generated/packs/objects",
    });
  }
  return sharedMerkleFetcher;
}

export function resetViewerMerkleFetcher(): void {
  sharedMerkleFetcher = null;
}

/** Preloads the single fixed `shc2-merkle-decode.wasm` once inside the persistent Worker (zero main-thread WASM compile). */
export async function preloadMerkleDecoder(
  opts?: MerkleWasmLoadOptions & { useWorker?: boolean },
): Promise<MerkleWasmDecoder | MerkleWorkerClient> {
  const useWorker = (opts?.useWorker ?? true) && canUseMerkleWorker();
  if (useWorker) {
    const client = getMerkleWorkerClient();
    await client.init("decode", {
      ...(isBrowserHttp()
        ? { url: resolveMerkleDecoderUrl() }
        : { localPath: "web/generated/wasm/shc2-merkle-decode.wasm" }),
      ...opts,
    });
    return client;
  }
  return getMerkleDecoder({
    ...(isBrowserHttp()
      ? { url: resolveMerkleDecoderUrl(), fetchFn: demoFetch }
      : { localPath: "web/generated/wasm/shc2-merkle-decode.wasm" }),
    ...opts,
  });
}

function buildMerkleAliasMap(): Map<number, string> {
  const map = new Map<number, string>();
  for (const m of MERKLE_CONFIG.manifests) {
    if (m.alias !== null && m.sha256) {
      map.set(m.alias, m.sha256);
    }
  }
  return map;
}

/* ---------- Unified On-Demand Codec WASM Loader (WasmModuleCache) ---------- */

const codecWasmCache = new WasmModuleCache();

/** Clears the in-memory codec WASM cache (for tests verifying fetch, deduplication, and SHA-256 rejection). */
export function clearCodecWasmCache(): void {
  codecWasmCache.clear();
}

function isBrowserHttp(): boolean {
  return typeof location !== "undefined" && /^https?:/.test(location.href);
}

interface CodecWasmSpec {
  name?: string;
  sha256: string;
  url: string;
  localName?: string;
  expectedBytes?: number;
}

function formatCodecLoadError(spec: CodecWasmSpec, err: unknown): CardError {
  const msg = (err as Error).message || String(err);
  if (/failed SHA-256 verification|failed static WASM audit/.test(msg)) {
    return new CardError(`${msg}. Refusing to run it.`);
  }
  const digest = spec.sha256;
  if (spec.name) {
    return new CardError(`Could not load the ${spec.name} codec (${digest.slice(0, 12)}…): ${msg}`);
  }
  return new CardError(
    `This card names its codec by a SHA-256 hash (${digest.slice(0, 12)}…) instead of a registered number. ${msg}, so this viewer cannot open this card.`,
  );
}

async function loadCodecWasm(
  spec: CodecWasmSpec,
  fetchFn: typeof fetch,
  hasCustomFetch: boolean,
  onWasmProgress?: WasmProgressCallback,
): Promise<Uint8Array> {
  const label = spec.name ? `The ${spec.name} codec` : "The hash-addressed codec";
  const localPath = spec.localName ? `codecs/${spec.localName}/${spec.localName}.wasm` : undefined;

  if (isBrowserHttp()) {
    const src: VerifiedWasmSource = {
      url: spec.url,
      sha256: spec.sha256,
      label,
      expectedBytes: spec.expectedBytes,
      auditMode: "codec",
    };
    try {
      return await codecWasmCache.getBytes(src, fetchFn, onWasmProgress);
    } catch (e) {
      throw formatCodecLoadError(spec, e);
    }
  }

  if (hasCustomFetch) {
    const rel = spec.url.replace(/^\.\.\//, "");
    const remoteSrc: VerifiedWasmSource = {
      url: `${DEMO_ISSUER_URL}/${rel}`,
      sha256: spec.sha256,
      label,
      expectedBytes: spec.expectedBytes,
      auditMode: "codec",
    };
    try {
      return await codecWasmCache.getBytes(remoteSrc, fetchFn, onWasmProgress);
    } catch (e) {
      const msg = (e as Error).message || String(e);
      if (/failed SHA-256 verification|failed static WASM audit/.test(msg)) {
        throw formatCodecLoadError(spec, e);
      }
      if (!localPath) {
        throw formatCodecLoadError(spec, e);
      }
      // Offline Bun tests may supply a custom fetchFn that only mocks issuer endpoints (JWKS/buckets/SHLs)
    }
  }

  if (localPath) {
    const localSrc: VerifiedWasmSource = {
      url: spec.url,
      sha256: spec.sha256,
      label,
      localPath,
      expectedBytes: spec.expectedBytes,
      auditMode: "codec",
    };
    try {
      return await codecWasmCache.getBytes(localSrc, undefined, onWasmProgress);
    } catch (e) {
      throw formatCodecLoadError(spec, e);
    }
  }

  throw new CardError(
    `This card names its codec by a SHA-256 hash (${spec.sha256.slice(0, 12)}…) instead of a registered number. This viewer runs only its registered codecs and published hash-addressed codecs, so it cannot open this card.`,
  );
}

/* ---------- Card Text Parsing & Sandboxed Codec Execution ---------- */

/** The text after "shc2:/" -> card bytes, with each way it can fail put in plain terms. */
function cardTextToBytes(body: string): Uint8Array {
  if (body.startsWith("b/")) {
    if (body.length === 2) {
      throw new CardError(`The link has nothing after "${SCHEME}b/"; the text that holds the record is missing.`, undefined, true);
    }
    try {
      return cardBytesFromText(SCHEME + body);
    } catch (e) {
      const m = (e as Error).message;
      if (/not base64url/.test(m)) {
        throw new CardError(
          `The link must contain only letters, digits, "-" and "_" after "${SCHEME}b/", but this one has other characters. It may have been copied incompletely or changed by the program it passed through.`,
          undefined,
          true,
        );
      }
      throw new CardError(CHECK_FAILED, undefined, true);
    }
  }
  return digitsToBytes(body);
}

/** The text after "shc2:/" -> raw card bytes (D3 refusals throw CardError). */
function readCardBytes(digits: string): Uint8Array {
  if (!digits) {
    throw new CardError(`The code has nothing after "${SCHEME}"; the digits that hold the record are missing.`, undefined, true);
  }
  try {
    return cardTextToBytes(digits);
  } catch (e) {
    if (e instanceof CardError) throw e;
    const m = (e as Error).message;
    if (/not a digit string/.test(m)) {
      throw new CardError(
        'The code must be digits only after "shc2:/", but this one contains other characters. It may have been copied incompletely or edited.',
        undefined,
        true,
      );
    }
    throw new CardError(CHECK_FAILED, undefined, true);
  }
}

/** What a codec failure means for the person holding the card. */
function codecFailure(name: string, e: unknown): string {
  if (e instanceof CodecError) {
    const said = e.message ? ` (codec message: ${e.message})` : "";
    switch (e.status) {
      case "MALFORMED":
        return `The ${name} codec could not read this card: it is damaged, cut off, or was not made for this codec${said}.`;
      case "UNSUPPORTED":
        return `This card uses a version or feature of ${name} that the codec shipped with this viewer does not support${said}.`;
      case "LIMIT":
        return `The record on this card exceeded the host execution limit${said}.`;
      default:
        return `The viewer stopped the ${name} codec: ${e.message}.`;
    }
  }
  return `The ${name} codec failed while reading this card, which means the card is damaged or was not made for this codec.`;
}

/**
 * Shared codec resolution & sandboxed execution (registered codecs AND hash-addressed codecs).
 * Routes ALL browser codec runs (QR/link cards AND linked records) through `runCodecInWorker`
 * when `Worker` is available, falling back to direct `runCodec` only in non-Worker environments.
 */
export async function decodeInnerCard(
  card: Card,
  opts: {
    fetchFn: typeof fetch;
    hasCustomFetch: boolean;
    useWorker?: boolean;
    maxInputBytes?: number;
    forceWasm?: boolean;
    cardBytes?: number;
    hasAuth?: boolean;
    onProgress?: LoadProgressCallback;
  },
): Promise<DecodedInnerCard> {
  const maxInputBytes = opts.maxInputBytes ?? LIMITS.inputBytes;
  const cardBytes = opts.cardBytes;
  const hasAuth = opts.hasAuth;

  // Unified Merkle v1 card (`codec.id === 3` or `"SH2"` magic): single fixed decoder WASM + MKV1 packs!
  if (isMerkleCard(card)) {
    let header;
    try {
      header = parseMerkleCardHeader(card.input);
    } catch (e) {
      throw new CardError(
        `Merkle-v1 card header is malformed: ${(e as Error).message}`,
        undefined,
        false,
      );
    }
    const shortHash = header.manifestHash
      ? `${header.manifestHash.slice(0, 12)}…`
      : header.manifestAlias !== null
        ? `alias ${header.manifestAlias}`
        : header.manifestPrefix16
          ? `${header.manifestPrefix16.slice(0, 12)}…`
          : "A0 baseline";

    const fetcher = getViewerMerkleFetcher(opts.hasCustomFetch ? opts.fetchFn : undefined);
    fetcher.resetTelemetry();

    const aliasMap = buildMerkleAliasMap();
    const knownManifestHashes = MERKLE_CONFIG.manifests.map((m) => m.sha256);
    const matchedManifest = MERKLE_CONFIG.manifests.find(
      (m) =>
        (header.manifestHash && m.sha256 === header.manifestHash) ||
        (header.manifestAlias !== null && m.alias === header.manifestAlias) ||
        (header.manifestPrefix16 && m.sha256.startsWith(header.manifestPrefix16)),
    );
    const displayCodecName = matchedManifest?.domain ?? "shc2-merkle";

    let maxPercent = hasAuth ? 10 : 5;
    const monotonicPct = (raw: number): number => {
      maxPercent = Math.max(maxPercent, Math.min(100, Math.round(raw)));
      return maxPercent;
    };

    const onWorkerProgress = opts.onProgress
      ? (ev: MerkleWorkerProgress) => {
          if (ev.stage === "wasm-download") {
            const frac = ev.totalBytes && ev.totalBytes > 0 ? Math.min(1, ev.loadedBytes / ev.totalBytes) : 0.35;
            const pct = monotonicPct(5 + frac * 7);
            opts.onProgress?.({
              stage: "downloading-codec",
              label: "Loading shc2-merkle-decode.wasm",
              detail:
                ev.loadedBytes > 0 || (ev.totalBytes && ev.totalBytes > 0)
                  ? `${formatTransferRatio(ev.loadedBytes, ev.totalBytes)} · Initializing decoder in Worker`
                  : "Downloading shc2-merkle-decode.wasm in Worker…",
              codecName: displayCodecName,
              cardBytes,
              loadedBytes: ev.loadedBytes,
              totalBytes: ev.totalBytes,
              percent: pct,
              hasAuth,
              fromCache: ev.fromCache,
              isMerkle: true,
              stepSub: ev.totalBytes ? formatTransferRatio(ev.loadedBytes, ev.totalBytes) : undefined,
            });
            return;
          }
          if (ev.stage === "wasm-compile") {
            const pct = monotonicPct(ev.fromCache ? 15 : 14);
            opts.onProgress?.({
              stage: "compiling-codec",
              label: ev.fromCache ? "Decoder Worker ready" : "Compiling decoder in Worker",
              detail: ev.fromCache
                ? `Resolving manifest ${shortHash}…`
                : "Compiling shc2-merkle-decode.wasm off the main thread…",
              codecName: displayCodecName,
              cardBytes,
              percent: pct,
              hasAuth,
              fromCache: ev.fromCache,
              isMerkle: true,
              stepSub: ev.fromCache ? "WASM cached" : "Compiling WASM",
            });
            return;
          }
          if (ev.stage === "fetch") {
            const f = ev.fetch;
            let frac: number;
            if (f.phase === "manifest") {
              frac =
                f.completedObjects >= 1
                  ? 0.04
                  : f.totalBytes && f.totalBytes > 0
                    ? 0.04 * Math.min(1, f.loadedBytes / f.totalBytes)
                    : 0.01;
            } else if (f.completedObjects >= f.totalObjects) {
              frac = 1;
            } else if (f.totalBytes && f.totalBytes > 0) {
              const knownRatio =
                f.knownSizeObjects && f.totalObjects > 0
                  ? Math.min(1, f.knownSizeObjects / f.totalObjects)
                  : 1;
              const byteFrac = Math.min(1, f.loadedBytes / f.totalBytes);
              frac = 0.04 + 0.96 * byteFrac * knownRatio;
            } else {
              frac = 0.04 + 0.96 * (f.completedObjects / Math.max(1, f.totalObjects));
            }
            const pct = monotonicPct(15 + frac * 55);
            const hasBytes = f.loadedBytes > 0 || (f.totalBytes !== null && f.totalBytes > 0);
            const bytesPart = hasBytes ? formatTransferRatio(f.loadedBytes, f.totalBytes) : `Manifest ${shortHash}`;
            const objPart = `${f.completedObjects}/${f.totalObjects} ${f.totalObjects === 1 ? "object" : "objects"}`;
            const cachePart = f.cacheHits > 0 ? ` · ${f.cacheHits} cached` : "";
            opts.onProgress?.({
              stage: "downloading-codec",
              label: "Fetching & verifying MKV1 packs",
              detail: `${bytesPart} · ${objPart}${cachePart}`,
              codecName: displayCodecName,
              cardBytes,
              loadedBytes: f.loadedBytes,
              totalBytes: f.totalBytes,
              percent: pct,
              hasAuth,
              fromCache: f.completedObjects > 0 && f.networkFetches === 0,
              isMerkle: true,
              stepSub: hasBytes ? formatTransferRatio(f.loadedBytes, f.totalBytes) : objPart,
            });
            return;
          }
          if (ev.stage === "hydrating") {
            const frac = ev.totalCount > 0 ? Math.min(1, ev.hydratedCount / ev.totalCount) : 1;
            const pct = monotonicPct(70 + frac * 25);
            opts.onProgress?.({
              stage: "hydrating-packs",
              label: "Loading packs in Worker",
              detail: ev.skipped
                ? `Packs already warm in Worker (${ev.hydratedCount}/${ev.totalCount})`
                : `Hydrating packs in Worker (${ev.hydratedCount}/${ev.totalCount})…`,
              codecName: displayCodecName,
              cardBytes,
              percent: pct,
              hasAuth,
              fromCache: ev.skipped,
              isMerkle: true,
              stepSub: `${ev.hydratedCount}/${ev.totalCount} packs`,
            });
            return;
          }
          if (ev.stage === "decoding") {
            const pct = monotonicPct(96);
            opts.onProgress?.({
              stage: "decoding",
              label: "Decoding card in Worker",
              detail: cardBytes
                ? `Expanding ${cardBytes.toLocaleString("en-US")} B card via shc2-merkle-decode.wasm`
                : "Running shc2_decode off the main thread…",
              codecName: displayCodecName,
              cardBytes,
              percent: pct,
              hasAuth,
              isMerkle: true,
            });
          }
        }
      : undefined;

    try {
      const res = await decodeMerkleCardInWorker(card.input, fetcher, {
        useWorker: opts.useWorker,
        aliasMap,
        knownManifestHashes,
        a0BaselineHash: MERKLE_CONFIG.a0BaselineHash || undefined,
        decoderOpts: isBrowserHttp()
          ? {
              url: resolveMerkleDecoderUrl(),
              ...(opts.hasCustomFetch ? { fetchFn: opts.fetchFn } : {}),
            }
          : { localPath: "web/generated/wasm/shc2-merkle-decode.wasm" },
        onWorkerProgress,
      });

      opts.onProgress?.({
        stage: "decoding",
        label: "Decoded via shc2-merkle-decode.wasm",
        detail: `${res.telemetry.networkFetches} fetched · ${res.telemetry.cacheHits} cached · SHA-256 verified`,
        codecName: res.manifest?.id ?? displayCodecName,
        cardBytes,
        hasAuth,
        percent: 100,
        fromCache: res.telemetry.networkFetches === 0,
        isMerkle: true,
      });

      const manifestDomain = MERKLE_CONFIG.manifests.find(
        (m) =>
          (res.header.manifestHash && m.sha256 === res.header.manifestHash) ||
          (res.manifest?.id && m.id === res.manifest.id),
      )?.domain;

      const outputBytes = new TextEncoder().encode(res.text).length;
      const run: CodecRun = {
        bundle: res.bundle ?? null,
        ...(res.shlink ? { shlink: res.shlink } : {}),
        text: res.text,
        info: MERKLE_CODEC_INFO,
        outputBytes,
        memoryBytes: res.telemetry.totalBytesResolved,
        milliseconds: res.milliseconds,
      };

      const aliasHash =
        res.header.manifestAlias !== null ? (aliasMap.get(res.header.manifestAlias) ?? null) : null;
      const resolvedManifestHash: string | null =
        res.header.manifestHash ?? aliasHash ?? (MERKLE_CONFIG.a0BaselineHash || null);

      return {
        run,
        codecId: MERKLE_CODEC_ID,
        codecName: manifestDomain ?? res.manifest?.id ?? "shc2-merkle",
        codecSha256: resolvedManifestHash ?? "",
        merkle: {
          manifestHash: resolvedManifestHash,
          manifestId: res.manifest?.id ?? null,
          hashModeName: res.header.hashModeName,
          cacheHits: res.telemetry.cacheHits,
          networkFetches: res.telemetry.networkFetches,
          bytesFetched: res.telemetry.bytesFetched,
          totalBytesResolved: res.telemetry.totalBytesResolved,
          objectCount: res.telemetry.resolvedObjects.length,
          verified: true,
          milliseconds: res.milliseconds,
          resolvedObjects: res.telemetry.resolvedObjects,
        },
      };
    } catch (e) {
      throw new CardError(
        `Merkle-v1 decode failed (${shortHash}): ${(e as Error).message}`,
        undefined,
        false,
      );
    }
  }

  // Built-in zero-WASM pass-through for registered codec id: 1 (`raw`, arbitrary bytes).
  if (!opts.forceWasm && canDecodeWithoutWasm(card.codec)) {
    const codec = CODECS.find((c) => "id" in card.codec && c.id === card.codec.id);
    const fallbackName = codec?.name ?? "raw";
    opts.onProgress?.({
      stage: "decoding",
      label: `Decoding ${fallbackName} card`,
      detail: "Built-in pass-through (zero WebAssembly download)",
      codecName: fallbackName,
      cardBytes,
      hasAuth,
      percent: 90,
      fromCache: true,
    });
    try {
      const run = decodeRawBytes(card.input, { maxInputBytes });
      return {
        run,
        codecId: codec?.id ?? 1,
        codecName: run.info?.name ?? fallbackName,
        codecSha256: codec?.sha256 ?? "",
      };
    } catch (e) {
      const isRefusal = e instanceof CodecError && (e.status === "HOST" || e.status === "LIMIT");
      throw new CardError(codecFailure(fallbackName, e), undefined, isRefusal);
    }
  }

  // Exact compatibility shim for published legacy v0 demo QRs + clear diagnostics for retired v0 WASM codecs.
  if (!canDecodeWithoutWasm(card.codec)) {
    const legacyMatch = lookupLegacyDemoCard(card);
    if (legacyMatch) {
      const equivalent = resolveEquivalentMerkleCard(legacyMatch);
      if (equivalent) {
        const scannedInnerBytes =
          ("rawBody" in card && card.rawBody instanceof Uint8Array
            ? card.rawBody.length
            : packInnerBody(card).length) + CHECK_BYTES;
        const merkleDecoded = await decodeInnerCard(equivalent.card, opts);
        return {
          ...merkleDecoded,
          legacyUpgrade: {
            legacyCodec: legacyMatch.legacyCodec,
            legacyBytes: scannedInnerBytes,
            merkleBytes: equivalent.merkleBytes,
            domain: legacyMatch.domain,
            sampleName: legacyMatch.sampleName,
          },
        };
      }
    }
    const retired = lookupRetiredLegacyCodec(card.codec);
    if (retired) {
      throw new CardError(formatRetiredLegacyCodecError(card.codec, retired), undefined, true);
    }
  }

  let codecId: number | null;
  let fallbackCodecName: string;
  let codecSha256: string;
  let spec: CodecWasmSpec;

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
    spec = {
      name: codec.name,
      sha256: codec.sha256,
      url: codec.url,
      localName: codec.name,
      expectedBytes: codec.wasmBytes,
    };
  } else {
    const digest = hex(card.codec.sha256);
    const codec = CODECS.find((c) => c.sha256 === digest);
    if (codec) {
      codecId = codec.id;
      fallbackCodecName = codec.name;
      codecSha256 = codec.sha256;
      spec = {
        name: codec.name,
        sha256: codec.sha256,
        url: codec.url,
        localName: codec.name,
        expectedBytes: codec.wasmBytes,
      };
    } else {
      const pinned = CODEC_PINS.find((c) => c.sha256 === digest);
      if (pinned) {
        codecId = null;
        fallbackCodecName = pinned.name;
        codecSha256 = pinned.sha256;
        spec = {
          name: pinned.name,
          sha256: pinned.sha256,
          url: pinned.url,
          localName: pinned.name,
          expectedBytes: pinned.wasmBytes,
        };
      } else {
        const ext = EXTENSIONS.find((e) => e.sha256 === digest);
        codecId = null;
        fallbackCodecName = ext?.name ?? `sha256:${digest.slice(0, 12)}`;
        codecSha256 = digest;
        spec = {
          name: ext?.name,
          sha256: digest,
          url: `../codecs/sha256/${digest}.wasm`,
          localName: ext?.name,
          expectedBytes: ext?.wasmBytes,
        };
      }
    }
  }

  let codecFromCache = false;
  const onWasmProgress: WasmProgressCallback | undefined = opts.onProgress
    ? (wp) => {
        codecFromCache = wp.fromCache;
        if (wp.phase === "downloading") {
          const total = wp.totalBytes;
          const frac = total && total > 0 ? Math.min(1, wp.loadedBytes / total) : null;
          const detail =
            total && total > 0
              ? `${formatTransferBytes(wp.loadedBytes)} of ${formatTransferBytes(total)}`
              : wp.loadedBytes > 0
                ? `${formatTransferBytes(wp.loadedBytes)} downloaded`
                : "Connecting to fetch sandboxed WebAssembly decoder…";
          opts.onProgress?.({
            stage: "downloading-codec",
            label: `Downloading ${fallbackCodecName} codec`,
            detail,
            codecName: fallbackCodecName,
            cardBytes,
            loadedBytes: wp.loadedBytes,
            totalBytes: total,
            percent: frac !== null ? Math.round(12 + frac * 68) : null,
            hasAuth,
            fromCache: false,
          });
        } else {
          opts.onProgress?.({
            stage: "verifying-codec",
            label: wp.fromCache
              ? `Using cached ${fallbackCodecName} codec`
              : `Verifying ${fallbackCodecName} codec`,
            detail: wp.fromCache
              ? `${formatTransferBytes(wp.loadedBytes)} · SHA-256 verified`
              : `${formatTransferBytes(wp.loadedBytes)} · Checking SHA-256 digest & static sandbox audit`,
            codecName: fallbackCodecName,
            cardBytes,
            loadedBytes: wp.loadedBytes,
            totalBytes: wp.totalBytes,
            percent: 85,
            hasAuth,
            fromCache: wp.fromCache,
          });
        }
      }
    : undefined;

  const wasm = await loadCodecWasm(spec, opts.fetchFn, opts.hasCustomFetch, onWasmProgress);

  const useWorker = opts.useWorker ?? typeof Worker !== "undefined";
  const emitDecodeStage = (workerStage: "compiling" | "decoding") => {
    if (!opts.onProgress) return;
    if (workerStage === "compiling") {
      opts.onProgress({
        stage: "compiling-codec",
        label: `Compiling ${fallbackCodecName} WebAssembly`,
        detail: `${formatTransferBytes(wasm.length)} · Preparing isolated zero-network Worker`,
        codecName: fallbackCodecName,
        cardBytes,
        loadedBytes: wasm.length,
        totalBytes: wasm.length,
        percent: 92,
        hasAuth,
        fromCache: codecFromCache,
      });
    } else {
      opts.onProgress({
        stage: "decoding",
        label: `Decoding clinical record`,
        detail: cardBytes
          ? `Expanding ${cardBytes.toLocaleString("en-US")} B card into FHIR JSON via ${fallbackCodecName}`
          : `Running ${fallbackCodecName} decoder locally`,
        codecName: fallbackCodecName,
        cardBytes,
        loadedBytes: wasm.length,
        totalBytes: wasm.length,
        percent: 97,
        hasAuth,
        fromCache: codecFromCache,
      });
    }
  };

  let run: CodecRun;
  try {
    run = useWorker
      ? await runCodecInWorker(wasm, card.input, {
          maxInputBytes,
          timeoutMs: LIMITS.timeoutMs,
          onStage: emitDecodeStage,
        })
      : (emitDecodeStage("decoding"), await runCodec(wasm, card.input, { maxInputBytes }));
  } catch (e) {
    const isRefusal = e instanceof CodecError && (e.status === "HOST" || e.status === "LIMIT");
    throw new CardError(codecFailure(fallbackCodecName, e), undefined, isRefusal);
  }

  const codecName = run.info?.name ?? fallbackCodecName;
  return { run, codecId, codecName, codecSha256 };
}

/* ---------- Top-Level Entrypoints: loadFromBytes / loadFromCard / loadFromText / loadRecord ---------- */

/**
 * Loads a raw SHC2 card byte buffer following D1–D3 check-then-show semantics:
 *  1. 2-byte check + wrapper parse (D3 refusal on damage or reserved tags)
 *  2. Inline signature or hash-list verification BEFORE codec WASM decode (D1)
 *  3. Sandboxed codec decode, returning full `LoadedRecord` (D2: failed checks never hide content).
 */
export async function loadFromBytes(
  bytes: Uint8Array,
  opts: LoadOptions & { digitsLength?: number } = {},
): Promise<LoadedRecord> {
  opts.onProgress?.({
    stage: "parsing",
    label: "Parsing card envelope",
    detail: `Checking ${bytes.length.toLocaleString("en-US")} B card header & integrity`,
    cardBytes: bytes.length,
    percent: 5,
  });

  const envelope = parseEnvelopeChecked(bytes);
  const fetchFn = opts.fetchFn ?? demoFetch;
  const hasAuth = envelope.auth.kind !== "none";
  let authStatus: AuthStatus = UNSIGNED_AUTH;

  // Step 2 (D1): Run signature / hash-list checks BEFORE running any codec WASM!
  if (envelope.auth.kind === "inline-sig") {
    opts.onProgress?.({
      stage: "verifying-auth",
      label: "Verifying issuer signature",
      detail: "Checking cryptographic signature before running codec",
      cardBytes: bytes.length,
      hasAuth: true,
      percent: 10,
    });
    authStatus = await checkInlineSignedEnvelope(envelope, {
      fetchFn,
      jwks: opts.jwks,
      jwksIssuer: opts.jwksIssuer,
      publicKeyBytes: opts.publicKeyBytes,
      allowedAlgs: opts.allowedAlgs,
      wasmBytes: opts.wasmBytes,
      forceWasm: opts.forceWasm,
    });
  } else if (envelope.auth.kind === "hash-bucket") {
    opts.onProgress?.({
      stage: "verifying-auth",
      label: "Verifying issuer hash-list",
      detail: `Checking ${displayIssuer(envelope.auth.iss)} k-anonymous status bucket`,
      cardBytes: bytes.length,
      hasAuth: true,
      percent: 10,
    });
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
  let decoded: DecodedInnerCard;
  try {
    decoded = await decodeInnerCard(envelope.inner, {
      fetchFn,
      hasCustomFetch: Boolean(opts.fetchFn),
      useWorker: opts.useWorker,
      maxInputBytes: LIMITS.inputBytes,
      cardBytes: bytes.length,
      hasAuth,
      onProgress: opts.onProgress,
    });
  } catch (e) {
    if (e instanceof CardError) {
      e.auth = authStatus;
      throw e;
    }
    throw new CardError((e as Error).message, authStatus);
  }

  const { run, codecId, codecName, codecSha256, merkle, legacyUpgrade } = decoded;
  const cardInfo: CardInfo = {
    bytes,
    cardBytes: bytes.length,
    digits: opts.digitsLength ?? bytes.length,
    codecId,
    codecName,
    codecSha256,
    codecInfo: run.info ?? null,
    bundleBytes: run.outputBytes,
    milliseconds: run.milliseconds,
    shlinkOnly: !run.bundle && Boolean(run.shlink),
    ...(merkle ? { merkle } : {}),
  };

  return {
    bundle: run.bundle ?? null,
    shlink: run.shlink,
    text: run.text,
    card: cardInfo,
    envelope,
    auth: authStatus,
    innerRawBody: envelope.inner.rawBody,
    ...(legacyUpgrade ? { legacyUpgrade } : {}),
  };
}

/**
 * Loads a card from its `shc2:/...` string or bare card body (`<digits>` or `b/<base64url>`).
 */
export async function loadFromCard(cardBodyOrUri: string, opts: LoadOptions = {}): Promise<LoadedRecord> {
  const body = cardBodyOrUri.startsWith(SCHEME) ? cardBodyOrUri.slice(SCHEME.length) : cardBodyOrUri;
  const bytes = readCardBytes(body);
  return loadFromBytes(bytes, { ...opts, digitsLength: body.length });
}

/**
 * Loads pasted/dropped text: either an `shc2:/` link/card text or raw FHIR Bundle JSON.
 */
export async function loadFromText(text: string, opts: LoadOptions = {}): Promise<LoadedRecord> {
  const trimmed = text.trim();
  const at = trimmed.indexOf(SCHEME);
  if (at >= 0 && !trimmed.startsWith("{")) {
    const body = trimmed.slice(at + SCHEME.length).replace(/\s+/g, "");
    return loadFromCard(body, opts);
  }
  let bundle: any;
  try {
    bundle = JSON.parse(text);
  } catch (e) {
    throw new Error(`Not valid JSON: ${(e as Error).message}`);
  }
  if (bundle?.resourceType !== "Bundle") {
    throw new Error(`Expected a FHIR Bundle; got resourceType "${bundle?.resourceType ?? "none"}".`);
  }
  return {
    bundle,
    text,
    card: null,
    envelope: null,
    auth: UNSIGNED_AUTH,
    innerRawBody: null,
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
  switch (source.kind) {
    case "alias":
    case "sample": {
      const resolved = resolveCardAlias(source.name);
      if (!resolved) {
        throw new UnknownLink(
          `No card or sample matches "${source.name}". Use a card link ("${SCHEME}…") or a codec/record alias like "#cgm-agp", "#ips-full", or "#cycle-log/power-tracker".`,
        );
      }
      return loadFromBytes(resolved.cardBytes, opts);
    }
    case "json":
      return loadFromText(source.text, opts);
    case "shc2":
      return loadFromCard(source.digits, opts);
    case "unknown":
      throw new UnknownLink(
        `The part of the link after "#" ("${source.fragment.length > 40 ? source.fragment.slice(0, 40) + "…" : source.fragment}") is not a card or known alias. Use "${SCHEME}…" or a codec/record alias like "#<codec>" or "#<codec>/<record>" (e.g. "#cgm-agp" or "#cgm-agp/libre-14d").`,
      );
    case "none":
      throw new NoSource("No Bundle given.");
  }
}

/** Backward-compatible loader returning the decoded FHIR Bundle (or `null` for link-only cards). */
export async function loadBundle(
  source: Source = sourceFromLocation(location),
  opts?: LoadOptions,
): Promise<any> {
  const rec = await loadRecord(source, opts);
  return rec.bundle;
}
