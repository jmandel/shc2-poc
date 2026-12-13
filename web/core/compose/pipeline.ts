import registry from "../../../registry.json";
/** One explicit FHIR selection, one Pack lookup and one live encode. */
import { issuerPack } from "../../../tools/cards/release.ts";
import { catalog } from "../../../src/pack-catalog.ts";
import { BASE, selectWithPreparation, type SelectedContent } from "./issuer.ts";
import {
  DEMO_ES384_KID_PREFIX8_HEX,
  DEMO_ES384_PRIVATE_JWK,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  MERKLE_COMPOSE_CONFIG,
  type ShlTargetPreset,
} from "./presets.ts";
import { MerkleObjectFetcher } from "../../../src/merkle-store.ts";
import type { EncodedMerkleCardResult } from "../../../src/merkle-wasm.ts";
import {
  encodeMerkleCardInWorker,
  type MerkleWorkerInitOptions,
  type MerkleWorkerProgress,
} from "../../../src/merkle-worker.ts";
import {
  AUTH_ALG,
  ES384_SIG_BYTES,
  MERKLE_CODEC_ID,
  pack,
  packAuthHashCheck,
  packInnerBody,
  type CodecRef,
} from "../../../src/card.ts";
import {
  computeSaltedCardHash,
  kidPrefix8,
  signCardInline,
  type HashBucketPayload,
} from "../../../src/auth.ts";
import { hex, hexToBytes, sha256 } from "../../../src/host.ts";
import { encodeQr } from "../../../src/qr.ts";
import { b64uEncode, encryptShlJwe, type EmbeddedLink } from "../../../src/shl.ts";
import { bytesToDigits, qrVersionForBytes, SCHEME, toLinkText } from "../../../src/transport.ts";
import { WasmModuleCache } from "../../../src/wasm-loader.ts";
import { saveDemoBucket, saveDemoShl } from "../../site/shared/demo-store.ts";
import {
  decodeMlDsa65PrivateKey,
  ML_DSA_65_DEMO_SIGNER_WASM_SHA256,
  ML_DSA_65_SIG_BYTES,
  signCardInlineBrowser,
  signHashBucketBrowser,
  type AkpPrivateJwk,
} from "../../../verify/demo-signer.ts";
import {
  effectiveLinkMode,
  findShlTarget,
  type ComposedOutput,
  type ComposerState,
  type HashListBucketInfo,
  type LinkedRecordInfo,
  type LinkMode,
  type MerkleComposeMeta,
} from "./state.ts";

const utf8 = new TextEncoder();
const countFmt = new Intl.NumberFormat("en-US");

export function b64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Exact authentication wrapper overhead (excluding the universal 2-byte check) for `DEMO_ISSUER`. */
export function computeWrapperOverheads(): {
  hashListBytes: number;
  signedEs384Bytes: number;
  signedBytes: number;
} {
  const issLen = utf8.encode(DEMO_ISSUER).length;
  // Hash-listed wrapper: 0x80 0x00 ENVELOPE_HASH_LISTED(1) || iss_len(1) || iss || salt(16)
  const hashListBytes = 3 + 1 + issLen + 16;
  // Standalone signed wrapper: 0x80 0x00 ENVELOPE_SIGNED(1) || alg_id(1) || key_ref(2+issLen+8) || bind_kind(1) || sig_len(LEB128) || sig
  const es384SigLenBytes = ES384_SIG_BYTES < 128 ? 1 : 2;
  const signedEs384Bytes = 4 + (2 + issLen + 8) + 1 + es384SigLenBytes + ES384_SIG_BYTES;
  const sigLenBytes = ML_DSA_65_SIG_BYTES < 128 ? 1 : ML_DSA_65_SIG_BYTES < 16384 ? 2 : 3;
  const signedBytes = 4 + (2 + issLen + 8) + 1 + sigLenBytes + ML_DSA_65_SIG_BYTES;
  return { hashListBytes, signedEs384Bytes, signedBytes };
}

export async function generateDecoyHashes(prefix: string, realHashHex: string): Promise<string[]> {
  const decoys: string[] = [];
  for (let i = 1; decoys.length < 3; i++) {
    const d = hex(await sha256(utf8.encode(`shc2-demo-decoy-v1:${prefix}:${i}`)));
    const candidate = `${prefix}${d.slice(prefix.length)}`;
    if (candidate !== realHashHex && !decoys.includes(candidate)) {
      decoys.push(candidate);
    }
  }
  return decoys;
}

/* ---------- Verified, Audited WASM & Signer Loaders ---------- */

export const wasmCache = new WasmModuleCache();

function resolveRelativeAssetUrl(relPath: string, baseHref?: string): string {
  if (baseHref) return new URL(relPath, baseHref).href;
  if (typeof location !== "undefined" && /^https?:/.test(location.href)) {
    return new URL(relPath, location.href).href;
  }
  return relPath;
}

export interface SignerAssets {
  wasmBytes: Uint8Array;
  privKeyBytes: Uint8Array;
  kidPrefix: Uint8Array;
}

let signerAssetsPromise: Promise<SignerAssets> | null = null;

export function loadSignerAssets(baseHref?: string): Promise<SignerAssets> {
  return (signerAssetsPromise ??= (async () => {
    try {
      const wasmUrl = resolveRelativeAssetUrl("../verify/ml-dsa-65-demo-signer.wasm", baseHref);
      const keyUrl = resolveRelativeAssetUrl("../verify/demo-key.jwk.json", baseHref);
      const [wasmBytes, keyRes] = await Promise.all([
        wasmCache.getBytes({
          url: wasmUrl,
          sha256: ML_DSA_65_DEMO_SIGNER_WASM_SHA256,
          label: "ml-dsa-65-demo-signer.wasm",
          auditMode: "signer",
        }),
        fetch(keyUrl),
      ]);
      if (!keyRes.ok) {
        throw new Error(`Could not load demo signing key (HTTP ${keyRes.status}).`);
      }
      const keyFile = await keyRes.json();
      const jwk: AkpPrivateJwk = keyFile.privateJwk ?? keyFile;
      const privKeyBytes = decodeMlDsa65PrivateKey(jwk);
      const kidPrefix = await kidPrefix8(DEMO_ISSUER_KID);
      return { wasmBytes, privKeyBytes, kidPrefix };
    } catch (err) {
      signerAssetsPromise = null;
      throw err;
    }
  })());
}

let es384SignerPromise: Promise<{ privateKey: CryptoKey; kidPrefix: Uint8Array }> | null = null;

export function loadEs384Signer(): Promise<{ privateKey: CryptoKey; kidPrefix: Uint8Array }> {
  return (es384SignerPromise ??= (async () => {
    try {
      const privateKey = await crypto.subtle.importKey(
        "jwk",
        DEMO_ES384_PRIVATE_JWK,
        { name: "ECDSA", namedCurve: "P-384" },
        false,
        ["sign"],
      );
      return { privateKey, kidPrefix: hexToBytes(DEMO_ES384_KID_PREFIX8_HEX) };
    } catch (err) {
      es384SignerPromise = null;
      throw err;
    }
  })());
}

export class ComposePipelineError extends Error {
  readonly phase: "payload" | "signing";
  constructor(phase: "payload" | "signing", message: string) {
    super(message);
    this.name = "ComposePipelineError";
    this.phase = phase;
  }
}

interface BoundShlRequest {
  slug: string;
  url: string;
  shlKey: Uint8Array;
  target: ShlTargetPreset;
}

let composeMerkleFetcher: MerkleObjectFetcher | null = null;

function formatComposeBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  if (bytes >= 10_000) return `${Math.round(bytes / 1_000)} KB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatComposeRatio(loadedBytes: number, totalBytes: number | null): string {
  if (totalBytes !== null && totalBytes > 0) {
    if (totalBytes >= 1_000_000) {
      return `${(loadedBytes / 1_000_000).toFixed(2)} / ${(totalBytes / 1_000_000).toFixed(2)} MB`;
    }
    if (totalBytes >= 10_000) {
      return `${Math.round(loadedBytes / 1_000)} / ${Math.round(totalBytes / 1_000)} KB`;
    }
    return `${formatComposeBytes(loadedBytes)} / ${formatComposeBytes(totalBytes)}`;
  }
  return formatComposeBytes(loadedBytes);
}

function resolveComposeEncoderOpts(baseHref?: string): MerkleWorkerInitOptions {
  const isHttp = typeof location !== "undefined" && /^https?:/.test(location.href);
  const url = resolveRelativeAssetUrl(
    MERKLE_COMPOSE_CONFIG.encodeWasmUrl || "../wasm/shc2-merkle-encode.wasm",
    baseHref,
  );
  return isHttp
    ? { url }
    : { url, localPath: "web/generated/wasm/shc2-merkle-encode.wasm" };
}

function formatComposeWorkerProgress(label: string, ev: MerkleWorkerProgress): string {
  if (ev.stage === "wasm-download") {
    const ratio =
      ev.loadedBytes > 0 || (ev.totalBytes !== null && ev.totalBytes > 0)
        ? ` (${formatComposeRatio(ev.loadedBytes, ev.totalBytes)})`
        : "";
    return `Downloading shc2-merkle-encode.wasm${ratio}…`;
  }
  if (ev.stage === "wasm-compile") {
    return ev.fromCache
      ? `Encoder Worker ready (${label})…`
      : "Compiling shc2-merkle-encode.wasm in Worker…";
  }
  if (ev.stage === "fetch") {
    const f = ev.fetch;
    const hasBytes = f.loadedBytes > 0 || (f.totalBytes !== null && f.totalBytes > 0);
    const bytesBit = hasBytes ? `${formatComposeRatio(f.loadedBytes, f.totalBytes)} · ` : "";
    const cacheBit = f.cacheHits > 0 ? ` · ${f.cacheHits} cached` : "";
    return `Fetching ${label} packs (${bytesBit}${f.completedObjects}/${f.totalObjects}${cacheBit})…`;
  }
  if (ev.stage === "hydrating") {
    return ev.skipped
      ? `Packs warm in Worker (${ev.hydratedCount}/${ev.totalCount})…`
      : `Loading ${label} packs in Worker (${ev.hydratedCount}/${ev.totalCount})…`;
  }
  if (ev.stage === "encoding") {
    return `Encoding ${label} in Worker…`;
  }
  return `Working in Worker (${label})…`;
}

function getComposeMerkleFetcher(baseHref?: string): MerkleObjectFetcher {
  if (!composeMerkleFetcher) {
    const isHttp = typeof location !== "undefined" && /^https?:/.test(location.href);
    const mirrors = isHttp || baseHref
      ? [
          resolveRelativeAssetUrl("../.well-known/shc2-packs", baseHref).replace(/\/+$/, ""),
          resolveRelativeAssetUrl("../packs", baseHref).replace(/\/+$/, ""),
        ]
      : [`${DEMO_ISSUER_URL}/.well-known/shc2-packs`, `${DEMO_ISSUER_URL}/packs`];
    composeMerkleFetcher = new MerkleObjectFetcher({
      mirrors,
      enableBrowserCache: isHttp,
      localDir: isHttp ? undefined : "web/generated/packs/objects",
    });
  }
  return composeMerkleFetcher;
}

interface BuiltInner {
  codecRef: CodecRef;
  innerBody: Uint8Array;
  codecRefBytes: number;
  origFhirBytes: number;
  entries: number;
  offlineSummary: string;
  selected?: SelectedContent;
  merkle?: MerkleComposeMeta;
  compressionLabel: "merkle-wasm" | "link-only";
  wasmEncodeMs: number | null;
  boundShlRequest: BoundShlRequest | null;
  staticShlInfo: LinkedRecordInfo | null;
}

async function deriveLocalShl(
  state: ComposerState,
  contentSeedBytes: Uint8Array,
  target: ShlTargetPreset,
  mode: LinkMode,
  label: string,
): Promise<{ slug: string; url: string; shlKey: Uint8Array; link: EmbeddedLink }> {
  const meta = utf8.encode(
    `shc2-compose-local-shl-v1|${state.presetId}|${target.id}|${mode}|${label}|`,
  );
  const seedInput = new Uint8Array(meta.length + contentSeedBytes.length);
  seedInput.set(meta, 0);
  seedInput.set(contentSeedBytes, meta.length);
  const seedHash = await sha256(seedInput);
  const slug = `local-${hex(seedHash).slice(0, 8)}`;

  const keyPreimage = utf8.encode("shc2-shl-key-v1:");
  const keyInput = new Uint8Array(keyPreimage.length + seedHash.length);
  keyInput.set(keyPreimage, 0);
  keyInput.set(seedHash, keyPreimage.length);
  const shlKey = await sha256(keyInput);

  const url = `${DEMO_ISSUER_URL}/demo-shl/${slug}.jwe`;
  const link: EmbeddedLink = {
    url,
    key: b64uEncode(shlKey),
    flag: "U",
    exp: target.exp,
    ...(label ? { label } : {}),
  };
  return { slug, url, shlKey, link };
}

async function resolveActiveShlink(
  state: ComposerState,
  contentSeedBytes: Uint8Array,
  target: ShlTargetPreset,
  linkMode: LinkMode,
  label: string,
): Promise<{
  activeShlink?: EmbeddedLink;
  boundShlRequest: BoundShlRequest | null;
  staticShlInfo: LinkedRecordInfo | null;
}> {
  if (linkMode === "off") {
    return { activeShlink: undefined, boundShlRequest: null, staticShlInfo: null };
  }
  if (utf8.encode(label).length > 128) {
    throw Error("Shorten the Health Link label to 128 UTF-8 bytes or fewer.");
  }
  if (state.bindLocalShl) {
    const derived = await deriveLocalShl(state, contentSeedBytes, target, linkMode, label);
    return {
      activeShlink: derived.link,
      boundShlRequest: {
        slug: derived.slug,
        url: derived.url,
        shlKey: derived.shlKey,
        target,
      },
      staticShlInfo: null,
    };
  }
  return {
    activeShlink: {
      url: target.url,
      key: target.key,
      flag: target.flag,
      exp: target.exp,
      ...(label ? { label } : {}),
    },
    boundShlRequest: null,
    staticShlInfo: {
      mode: "static-demo",
      slug: null,
      url: target.url,
      flag: target.flag,
      remoteCodecName: target.remoteCodecName,
      remoteCardBytes: null,
      publishedLocal: false,
      signMs: null,
    },
  };
}

async function buildInnerPayload(
  state: ComposerState,
  baseHref?: string,
  onCodecBusy?: (message: string | null) => void,
  isStale?: () => boolean,
  check?: ComposeCardParams["check"],
): Promise<BuiltInner> {
  const mode = effectiveLinkMode(state);
  let selected: SelectedContent | undefined;
  if (mode !== "link-only") {
    onCodecBusy?.("Checking the selected Bundle…");
    selected = check ? await check(state) : await selectWithPreparation(state.jsonText, state);
    if (isStale?.()) throw Error("Selection superseded");
  }
  const content = utf8.encode(selected?.text ?? "");
  const { activeShlink, boundShlRequest, staticShlInfo } = await resolveActiveShlink(
    state, content, findShlTarget(state.shlTargetId), mode, state.shlLabel,
  );
  const domain = selected ? state.merkleManifestDomain : BASE;
  const pack=issuerPack(state.cardUse,domain);
  const fields: string[] = [];
  if (selected) fields.push('"bundle":' + selected.text);
  if (activeShlink) fields.push('"shlink":' + JSON.stringify(activeShlink));
  const inputJson = "{" + fields.join(",") + "}";
  const report = (message: string | null) => {
    if (!isStale?.()) onCodecBusy?.(message);
  };
  report("Encoding with " + (domain === BASE ? "Base" : domain) + "…");
  let result: EncodedMerkleCardResult;
  try {
    result = await encodeWithPack(inputJson, pack.hash, baseHref,
      (ev) => report(formatComposeWorkerProgress(domain, ev)));
  } finally {
    report(null);
  }

  const codecRef = { id: MERKLE_CODEC_ID };
  const { header, manifest, bytes, telemetry, milliseconds, breakdown } = result;
  const entries = selected?.entries ?? 0;
  return {
    codecRef,
    innerBody: packInnerBody({ codec: codecRef, input: bytes }),
    codecRefBytes: 1,
    origFhirBytes: content.length,
    entries,
    offlineSummary: selected ? state.cardUse + " · " + countFmt.format(entries) + " entries" : "Link only",
    selected,
    merkle: {
      inputJson,
      breakdown,
      headerBytes: header.headerBytes,
      manifestDomain: domain,
      manifestId: manifest?.id ?? null,
      manifestHash: pack.hash ?? catalog.base,
      hashModeName: header.hashModeName,
      cacheHits: telemetry.cacheHits,
      networkFetches: telemetry.networkFetches,
      bytesFetched: telemetry.bytesFetched,
      objectCount: telemetry.resolvedObjects.length,
    },
    compressionLabel: selected ? "merkle-wasm" : "link-only",
    wasmEncodeMs: Math.max(1, Math.round(milliseconds)),
    boundShlRequest,
    staticShlInfo,
  };
}

// Explain can request a second measurement using the exact same FHIR and
// embedded link. It never replaces, signs or republishes the original output.
export function encodeWithPack(
  inputJson: string,
  hash: string | null,
  baseHref?: string,
  onWorkerProgress?: (ev: MerkleWorkerProgress) => void,
) {
  const fetcher = getComposeMerkleFetcher(baseHref);
  fetcher.resetTelemetry();
  return encodeMerkleCardInWorker(inputJson, hash, fetcher, {
    a0BaselineHash: catalog.base,
    encoderOpts: { ...resolveComposeEncoderOpts(baseHref), sha256: registry.merkle.encoderSha256 },
    onWorkerProgress,
  });
}

export interface ComposeCardParams {
  check?: (state: ComposerState) => Promise<SelectedContent>;
  state: ComposerState;
  siteRootUrl: string;
  viewRootUrl?: string;
  baseHref?: string;
  onCodecBusy?: (message: string | null) => void;
  onSigningStart?: () => void;
  isStale?: () => boolean;
}

/**
 * Pure async composition, live signing (ML-DSA-65 / ES384 / hash-listed), SHL binding,
 * and QR generation. Returns `null` if superseded (`isStale`), or throws `ComposePipelineError`.
 */
export async function composeCard(params: ComposeCardParams): Promise<ComposedOutput | null> {
  const { state, siteRootUrl, baseHref, onCodecBusy, onSigningStart, isStale } = params;

  let built: BuiltInner;
  try {
    built = await buildInnerPayload(state, baseHref, onCodecBusy, isStale, params.check);
  } catch (e) {
    throw new ComposePipelineError("payload", (e as Error).message);
  }
  if (isStale?.()) return null;

  const { codecRef, innerBody, codecRefBytes, boundShlRequest } = built;
  const payloadBytes = Math.max(0, innerBody.length - codecRefBytes);
  const checkBytes = 2;

  let cardBytes: Uint8Array;
  let signMs: number | null = null;
  let bucket: HashListBucketInfo | null = null;
  let linkedRecord: LinkedRecordInfo | null = built.staticShlInfo;

  const needsMlDsaSigner =
    state.authType === "hash-listed" || state.authType === "signed" || Boolean(boundShlRequest);
  const needsEs384Signer = state.authType === "signed-es384";
  const needsAnySigner = needsMlDsaSigner || needsEs384Signer;

  if (!needsAnySigner) {
    cardBytes = pack({ codec: codecRef, input: innerBody.subarray(codecRefBytes) });
  } else {
    onSigningStart?.();
    try {
      const assets = needsMlDsaSigner ? await loadSignerAssets(baseHref) : null;
      if (isStale?.()) return null;

      let totalSignMs = 0;

      // 1. If bound linked record is active, sign & bind the remote application/shc2 card to this innerBody
      if (boundShlRequest && assets) {
        const targetInnerBytes = b64ToBytes(boundShlRequest.target.remoteInnerB64);
        const t0 = performance.now();
        const signedRemoteShc2 = await signCardInlineBrowser({
          card: targetInnerBytes,
          privateKey: assets.privKeyBytes,
          keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: assets.kidPrefix },
          wasmBytes: assets.wasmBytes,
          previewInnerBody: innerBody,
        });
        const shlSignMs = Math.max(1, Math.round(performance.now() - t0));
        totalSignMs += shlSignMs;
        if (isStale?.()) return null;

        const jwe = await encryptShlJwe(signedRemoteShc2, boundShlRequest.shlKey, "application/shc2");
        if (isStale?.()) return null;

        const publishedLocal = saveDemoShl(boundShlRequest.slug, jwe);
        linkedRecord = {
          mode: "bound-local",
          slug: boundShlRequest.slug,
          url: boundShlRequest.url,
          flag: "U",
          remoteCodecName: boundShlRequest.target.remoteCodecName,
          remoteCardBytes: signedRemoteShc2.length,
          publishedLocal,
          signMs: shlSignMs,
        };
      }

      // 2. Wrap the composed card according to selected card authentication type
      if (state.authType === "unsigned") {
        cardBytes = pack({ codec: codecRef, input: innerBody.subarray(codecRefBytes) });
      } else if (state.authType === "hash-listed") {
        const hashHex = hex(await computeSaltedCardHash(state.hashListSalt, innerBody));
        const prefix = hashHex.slice(0, 4);
        const decoys = await generateDecoyHashes(prefix, hashHex);
        const bucketPayload: HashBucketPayload = state.hashListRevoked
          ? {
              iss: DEMO_ISSUER_URL,
              prefix,
              iat: Math.floor(Date.now() / 1000),
              hashes: [...decoys].sort(),
              revoked: [hashHex],
            }
          : {
              iss: DEMO_ISSUER_URL,
              prefix,
              iat: Math.floor(Date.now() / 1000),
              hashes: [...decoys, hashHex].sort(),
            };

        const t0 = performance.now();
        const jws = await signHashBucketBrowser({
          bucket: bucketPayload,
          privateKey: assets!.privKeyBytes,
          kid: DEMO_ISSUER_KID,
          wasmBytes: assets!.wasmBytes,
        });
        totalSignMs += Math.max(1, Math.round(performance.now() - t0));
        if (isStale?.()) return null;

        const bucketJson = JSON.stringify({ jws }, null, 2) + "\n";
        const publishedLocal = saveDemoBucket(prefix, jws, bucketJson);
        bucket = { prefix, hashHex, payload: bucketPayload, bucketJson, publishedLocal };
        cardBytes = packAuthHashCheck({ iss: DEMO_ISSUER, salt: state.hashListSalt, inner: innerBody });
      } else if (state.authType === "signed-es384") {
        // Signed QR card (inline ECDSA P-384 / SHA-384, classical transitional)
        const es384 = await loadEs384Signer();
        if (isStale?.()) return null;
        const t0 = performance.now();
        cardBytes = await signCardInline({
          card: innerBody,
          privateKey: es384.privateKey,
          algId: AUTH_ALG.ES384,
          keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: es384.kidPrefix },
        });
        totalSignMs += Math.max(1, Math.round(performance.now() - t0));
        if (isStale?.()) return null;
      } else {
        // Signed card (inline ML-DSA-65 signature, standalone)
        const t0 = performance.now();
        cardBytes = await signCardInlineBrowser({
          card: innerBody,
          privateKey: assets!.privKeyBytes,
          keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: assets!.kidPrefix },
          wasmBytes: assets!.wasmBytes,
        });
        totalSignMs += Math.max(1, Math.round(performance.now() - t0));
        if (isStale?.()) return null;
      }

      signMs = totalSignMs;
    } catch (e) {
      throw new ComposePipelineError("signing", (e as Error).message);
    }
  }

  const authBytes = cardBytes.length - innerBody.length - checkBytes;
  const qrPrefix = siteRootUrl + "#" + SCHEME;
  const qrL = qrVersionForBytes(cardBytes.length, { prefix: qrPrefix, ecLevel: "L" });
  const qrM = qrVersionForBytes(cardBytes.length, { prefix: qrPrefix, ecLevel: "M" });
  const digits = bytesToDigits(cardBytes);

  // Only a genuine capacity miss should be presented as an oversized card.
  const qr =
    qrL === null
      ? null
      : encodeQr(
          [
            { mode: "byte", data: qrPrefix },
            { mode: "numeric", data: digits },
          ],
          { ecLevel: "L" },
        );

  const linkText = toLinkText(cardBytes, siteRootUrl + "#");
  const viewerHref = toLinkText(cardBytes, "../view/#");

  return {
    cardBytes,
    innerBody,
    authBytes,
    codecRefBytes,
    payloadBytes,
    checkBytes,
    origFhirBytes: built.origFhirBytes,
    entries: built.entries,
    offlineSummary: built.offlineSummary,
    selected: built.selected,
    ...(built.merkle ? { merkle: built.merkle } : {}),
    compressionLabel: built.compressionLabel,
    wasmEncodeMs: built.wasmEncodeMs,
    qr,
    qrPrefix,
    qrL,
    qrM,
    digits,
    linkText,
    viewerHref,
    signMs,
    bucket,
    linkedRecord,
  };
}
