/**
 * compose/src/pipeline.ts — DOM-free composition, budget fitting, WASM loading,
 * live ML-DSA-65 / ES384 signing, SHL binding, and IG-aware `fromBundle` detection.
 */
import {
  DEMO_ES384_KID_PREFIX8_HEX,
  DEMO_ES384_PRIVATE_JWK,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  FHIR_GENERIC_WASM_SHA256,
  MERKLE_COMPOSE_CONFIG,
  type ShlTargetPreset,
} from "./presets.ts";
import { type PrepareStats } from "../../../codecs/fhir-generic/prepare.ts";
import {
  VERBATIM_PREPARE_POLICY,
  type PreparePolicy,
  type ThinningReport,
} from "../../../src/prepare.ts";
import { MerkleObjectFetcher } from "../../../src/merkle-store.ts";
import type { EncodedMerkleCardResult } from "../../../src/merkle-wasm.ts";
import {
  encodeMerkleCardInWorker,
  prepareBundleInWorker,
  type MerkleWorkerInitOptions,
  type MerkleWorkerProgress,
} from "../../../src/merkle-worker.ts";
import { IPS_FROM_BUNDLE } from "../../../codecs/ips-full/from-bundle.ts";
import { BP_SMBP_FROM_BUNDLE } from "../../../codecs/bp-smbp/from-bundle.ts";
import { CGM_AGP_FROM_BUNDLE } from "../../../codecs/cgm-agp/from-bundle.ts";
import { ONCOLOGY_MCODE_FROM_BUNDLE } from "../../../codecs/oncology-mcode/from-bundle.ts";
import { INSURANCE_CARD_FROM_BUNDLE } from "../../../codecs/insurance-card/from-bundle.ts";
import { ADI_POLST_FROM_BUNDLE } from "../../../codecs/adi-polst/from-bundle.ts";
import { PGX_CPIC_FROM_BUNDLE } from "../../../codecs/pgx-cpic/from-bundle.ts";
import { CIED_IMPLANT_FROM_BUNDLE } from "../../../codecs/cied-implant/from-bundle.ts";
import { DENTAL_CHART_FROM_BUNDLE } from "../../../codecs/dental-chart/from-bundle.ts";
import { ECG_STRIP_FROM_BUNDLE } from "../../../codecs/ecg-strip/from-bundle.ts";
import { EYE_EXAM_FROM_BUNDLE } from "../../../codecs/eye-exam/from-bundle.ts";
import { GROWTH_CHART_FROM_BUNDLE } from "../../../codecs/growth-chart/from-bundle.ts";
import { GENETIC_PEDIGREE_FROM_BUNDLE } from "../../../codecs/genetic-pedigree/from-bundle.ts";
import { CYCLE_LOG_FROM_BUNDLE } from "../../../codecs/cycle-log/from-bundle.ts";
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
import {
  buildBundleRefMap,
  hasCoding,
  validateSinglePatientScope,
  type BundleRefMap,
  type FromBundleProcessor,
  type FromBundleResult,
  type IndexedBundleEntry,
} from "../../../src/from-bundle.ts";
import {
  fitToBudget,
  type BudgetClinicalRisk,
} from "../../../src/budget.ts";
import {
  encodeCodec,
  FHIR_GENERIC_CODEC_ID,
  hex,
  hexToBytes,
  LIMITS,
  runCodec,
  sha256,
} from "../../../src/host.ts";
import { encodeQr, type QrCode } from "../../../src/qr.ts";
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
  computeBudgetAnalysis,
  getBudgetStepsForCodec,
  type BudgetUiAnalysis,
} from "./budget.ts";
import {
  activeCodecName,
  computeJsonDirty,
  effectiveLinkMode,
  findDomainPreset,
  findGenericPreset,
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

/* ---------- v3 Open-World Zero-Coercion Pocket Card Composer ---------- */

/** All 14 v3 3-Hook Pocket Cards supporting dual-mode open-world lossless + closed-profile encoding. */
export const V3_OPEN_WORLD_POCKET_CARDS = new Set<string>([
  "ips-full",
  "cgm-agp",
  "ecg-strip",
  "adi-polst",
  "insurance-card",
  "oncology-mcode",
  "pgx-cpic",
  "eye-exam",
  "dental-chart",
  "genetic-pedigree",
  "bp-smbp",
  "cied-implant",
  "growth-chart",
  "cycle-log",
]);

/** Returns `true` when `codecName` is a v3 3-Hook Pocket Card supporting zero-coercion open-world lossless mode. */
export function isV3OpenWorldPocketCard(codecName: string): boolean {
  return V3_OPEN_WORLD_POCKET_CARDS.has(codecName);
}

export interface ComposeZeroCoercionParams {
  codecName: string;
  bundle: Record<string, unknown>;
  /** Optional pre-loaded WASM module or raw bytes; if omitted, loaded via `loadCodecWasm` using `wasmSha256`. */
  wasm?: WebAssembly.Module | Uint8Array;
  /** Hex SHA-256 of the codec WASM module (computed automatically if `wasm` is `Uint8Array`). */
  wasmSha256?: string;
  baseHref?: string;
  /** Target QR version for direct open-world lossless encoding (default: 40; e.g. 25 for phone screens). */
  targetQrVersion?: number;
  /** Optional embedded SMART Health Link to carry alongside the Bundle. */
  shlink?: EmbeddedLink;
  /** Optional viewer QR prefix (defaults to `https://lab.smarthealth.cards/#shc2:/`). */
  viewerPrefix?: string;
  /** Optional clinical risk ceiling for fallback `budget.ts` thinning. */
  maxClinicalRisk?: BudgetClinicalRisk;
}

export interface ComposeZeroCoercionResult {
  mode: "open-world-lossless" | "closed-profile-projected";
  codecName: string;
  cardBytes: Uint8Array;
  qrVersion: number | null;
  fitsTarget: boolean;
  lossless: boolean;
  shlinkRecommended: boolean;
  openWorldCardBytes?: number;
  openWorldQrVersion?: number | null;
  projection?: FromBundleResult<any>;
  appliedBudgetStepIds?: string[];
  budgetReceipts?: string[];
}

/**
 * Zero-coercion composer for v3 3-Hook Pocket Cards (`ips-full`, `cgm-agp`, `ecg-strip`,
 * `adi-polst`, `insurance-card`).
 *
 * 1. When the raw/upstream Bundle fits within `targetQrVersion` directly through the v3 codec's
 *    open-world lossless mode (zero coercion, zero dropped fields, zero relabeling), returns that
 *    lossless card immediately.
 * 2. When tighter QR density is needed (or for closed-only codecs), falls back explicitly to
 *    closed-profile `fromBundle` projection + risk-ordered `budget.ts` thinning and recommends
 *    attaching a bound `SHLink` (`shlinkRecommended: true`) to preserve the full upstream record.
 */
export async function composeZeroCoercionBundle(
  params: ComposeZeroCoercionParams,
): Promise<ComposeZeroCoercionResult> {
  const {
    codecName,
    bundle,
    wasm,
    baseHref,
    targetQrVersion = 40,
    shlink,
    viewerPrefix,
    maxClinicalRisk,
  } = params;

  let encodeCardPayload: (payload: unknown) => Promise<Uint8Array>;
  if (wasm) {
    let mod: WebAssembly.Module;
    let sha256Hex: string;
    if (wasm instanceof Uint8Array) {
      sha256Hex = params.wasmSha256 ?? hex(await sha256(wasm));
      mod = await WebAssembly.compile(wasm);
    } else {
      if (!params.wasmSha256) {
        throw new Error("composeZeroCoercionBundle requires wasmSha256 when wasm is a pre-compiled WebAssembly.Module");
      }
      sha256Hex = params.wasmSha256;
      mod = wasm;
    }
    const codecRef: CodecRef = { sha256: hexToBytes(sha256Hex) };
    encodeCardPayload = async (payload: unknown) => {
      const enc = await encodeCodec(mod, payload);
      return pack({ codec: codecRef, input: enc.bytes });
    };
  } else {
    const manifestPin = MERKLE_COMPOSE_CONFIG.manifests.find((m) => m.domain === codecName);
    const manifestHash = manifestPin?.sha256 ?? null;
    const fetcher = getComposeMerkleFetcher(baseHref);
    const encoderOpts = resolveComposeEncoderOpts(baseHref);
    const codecRef: CodecRef = { id: MERKLE_CODEC_ID };
    encodeCardPayload = async (payload: unknown) => {
      const enc = await encodeMerkleCardInWorker(payload, manifestHash, fetcher, {
        a0BaselineHash: MERKLE_COMPOSE_CONFIG.a0BaselineHash || undefined,
        encoderOpts,
      });
      return pack({ codec: codecRef, input: enc.bytes });
    };
  }

  const measureQr = (cardBytes: Uint8Array) =>
    qrVersionForBytes(cardBytes.length, { ...(viewerPrefix ? { prefix: viewerPrefix } : {}), ecLevel: "L" });

  let openWorldCardBytes: number | undefined;
  let openWorldQrVersion: number | null | undefined;

  // 1. Prefer direct zero-coercion open-world lossless encoding via unified Merkle v1 / v3 pocket card.
  if (isV3OpenWorldPocketCard(codecName)) {
    const rawEnvelope = shlink ? { bundle, shlink } : { bundle };
    const cardBytes = await encodeCardPayload(rawEnvelope);
    const qrVersion = measureQr(cardBytes);
    openWorldCardBytes = cardBytes.length;
    openWorldQrVersion = qrVersion;

    if (qrVersion !== null && qrVersion <= targetQrVersion) {
      return {
        mode: "open-world-lossless",
        codecName,
        cardBytes,
        qrVersion,
        fitsTarget: true,
        lossless: true,
        shlinkRecommended: false,
        openWorldCardBytes,
        openWorldQrVersion,
      };
    }
  }

  // 2. Tighter QR density needed (or closed-only codec): explicit closed-profile projection + risk-ordered budget thinning.
  const processor = FROM_BUNDLE_PROCESSORS.find((p) => p.codecName === codecName);
  if (!processor) {
    throw new Error(`No fromBundle processor registered for codec "${codecName}"`);
  }
  const projection = processor.fromBundle(bundle);
  const steps = getBudgetStepsForCodec(codecName) ?? [];
  const encodeModel = async (m: unknown): Promise<Uint8Array> => {
    const payload =
      shlink && m && typeof m === "object" && !Array.isArray(m)
        ? { ...(m as Record<string, unknown>), shlink }
        : m;
    return encodeCardPayload(payload);
  };

  if (steps.length > 0) {
    const fitted = await fitToBudget(projection.model, steps, encodeModel, {
      targetQrVersion,
      orderByRisk: true,
      ...(maxClinicalRisk ? { maxClinicalRisk } : {}),
      ...(viewerPrefix ? { viewerPrefix } : {}),
    });
    const finalCard = await encodeModel(fitted.model);
    const finalQr = measureQr(finalCard);
    return {
      mode: "closed-profile-projected",
      codecName,
      cardBytes: finalCard,
      qrVersion: finalQr,
      fitsTarget: finalQr !== null && finalQr <= targetQrVersion,
      lossless: false,
      shlinkRecommended: true,
      ...(openWorldCardBytes !== undefined ? { openWorldCardBytes, openWorldQrVersion } : {}),
      projection,
      appliedBudgetStepIds: fitted.appliedStepIds,
      budgetReceipts: fitted.receipts,
    };
  }

  const projectedCard = await encodeModel(projection.model);
  const projectedQr = measureQr(projectedCard);
  return {
    mode: "closed-profile-projected",
    codecName,
    cardBytes: projectedCard,
    qrVersion: projectedQr,
    fitsTarget: projectedQr !== null && projectedQr <= targetQrVersion,
    lossless: false,
    shlinkRecommended: true,
    ...(openWorldCardBytes !== undefined ? { openWorldCardBytes, openWorldQrVersion } : {}),
    projection,
    appliedBudgetStepIds: [],
    budgetReceipts: [],
  };
}

/* ---------- IG-Aware fromBundle Detection ---------- */

export const FROM_BUNDLE_PROCESSORS: readonly FromBundleProcessor<any>[] = [
  IPS_FROM_BUNDLE,
  BP_SMBP_FROM_BUNDLE,
  CGM_AGP_FROM_BUNDLE,
  ONCOLOGY_MCODE_FROM_BUNDLE,
  INSURANCE_CARD_FROM_BUNDLE,
  ADI_POLST_FROM_BUNDLE,
  PGX_CPIC_FROM_BUNDLE,
  CIED_IMPLANT_FROM_BUNDLE,
  DENTAL_CHART_FROM_BUNDLE,
  ECG_STRIP_FROM_BUNDLE,
  EYE_EXAM_FROM_BUNDLE,
  GROWTH_CHART_FROM_BUNDLE,
  GENETIC_PEDIGREE_FROM_BUNDLE,
  CYCLE_LOG_FROM_BUNDLE,
];

export type FromBundleDetection =
  | { kind: "match"; processor: FromBundleProcessor<any>; score: number; parsed: unknown }
  | { kind: "blocked"; reason: string; parsed: unknown }
  | null;

/**
 * Selects the primary `Composition` entry for single-patient scope validation, preferring
 * an HL7 IPS `Composition` (`type` coding LOINC `60591-5`) over any non-IPS `Composition`.
 */
export function selectPrimaryComposition(refMap: BundleRefMap): IndexedBundleEntry | undefined {
  return (
    refMap.entries.find(
      (e) => e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"]),
    ) ?? refMap.entries.find((e) => e.resourceType === "Composition")
  );
}

function extractFhirBundle(parsed: unknown): any | null {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.resourceType === "Bundle" && Array.isArray(obj.entry)) return obj;
  if (obj.bundle && typeof obj.bundle === "object" && !Array.isArray(obj.bundle)) {
    const inner = obj.bundle as Record<string, unknown>;
    if (inner.resourceType === "Bundle" && Array.isArray(inner.entry)) return inner;
  }
  return null;
}

export function detectFromBundleMatch(jsonText: string): FromBundleDetection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  const bundle = extractFhirBundle(parsed);
  if (!bundle) return null;

  const refMap = buildBundleRefMap(bundle);
  const compEntry = selectPrimaryComposition(refMap);
  const compSubject = compEntry ? refMap.resolve(compEntry.resource.subject, compEntry.resource) : undefined;
  const scope = validateSinglePatientScope(refMap, compSubject);
  if (!scope.ok) {
    return { kind: "blocked", reason: scope.reason, parsed: bundle };
  }

  let best: { kind: "match"; processor: FromBundleProcessor<any>; score: number; parsed: unknown } | null = null;
  for (const processor of FROM_BUNDLE_PROCESSORS) {
    try {
      const score = processor.canProject(bundle);
      if (score >= 50 && (!best || score > best.score)) {
        best = { kind: "match", processor, score, parsed: bundle };
      }
    } catch {
      // ignore processor check failure on malformed inputs
    }
  }
  return best;
}

/* ---------- Byte, Wrapper & SHL Estimators ---------- */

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

export function estimateShlinkWireBytes(link: EmbeddedLink): number {
  const smallLenBits = (n: number) => (n < 31 ? 5 : 5 + (n - 31 < 128 ? 8 : 16));
  const urlBody = utf8.encode(link.url.startsWith("https://") ? link.url.slice(8) : link.url);
  let bits = 1 + smallLenBits(urlBody.length) + urlBody.length * 8 + 256 + 3;
  if (link.exp !== undefined) {
    let v = Math.max(0, Math.floor(link.exp));
    do {
      bits += 8;
      v = Math.floor(v / 128);
    } while (v > 0);
  }
  if (link.flag) {
    bits += 2;
    if (link.flag !== "L" && link.flag !== "P" && link.flag !== "LP") {
      const flLen = utf8.encode(link.flag).length;
      bits += smallLenBits(flLen) + flLen * 8;
    }
  }
  if (link.label) {
    const lbLen = utf8.encode(link.label).length;
    bits += smallLenBits(lbLen) + lbLen * 8;
  }
  return Math.ceil(bits / 8);
}

export function estimateShlinkReserveBytes(state: ComposerState): number {
  const linkMode = effectiveLinkMode(state);
  if (linkMode !== "summary-with-link") return 0;
  try {
    const target = findShlTarget(state.shlTargetId);
    const label = state.shlLabel.trim().slice(0, 128);
    const sampleLink: EmbeddedLink = state.bindLocalShl
      ? {
          url: `${DEMO_ISSUER_URL}/demo-shl/local-00000000.jwe`,
          key: b64uEncode(new Uint8Array(32)),
          flag: "U",
          exp: target.exp,
          ...(label ? { label } : {}),
        }
      : {
          url: target.url,
          key: target.key,
          flag: target.flag,
          exp: target.exp,
          ...(label ? { label } : {}),
        };
    return Math.max(1, estimateShlinkWireBytes(sampleLink));
  } catch {
    return 110;
  }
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

export function loadCodecWasm(
  codecName: string,
  wasmSha256: string,
  baseHref?: string,
): Promise<WebAssembly.Module> {
  return wasmCache.getModule({
    url: resolveRelativeAssetUrl(`../codecs/sha256/${wasmSha256}.wasm`, baseHref),
    sha256: wasmSha256,
    label: `${codecName}.wasm`,
    auditMode: "codec",
  });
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

/* ---------- Bounded LRU Cache for Merkle Worker Encodes (Budget + Recompute) ---------- */

const MAX_MERKLE_ENCODE_CACHE = 48;
const merkleEncodeCache = new Map<string, EncodedMerkleCardResult>();

function makeMerkleEncodeCacheKey(manifestHash: string | null, serializedJson: string): string {
  return `${manifestHash ?? "a0"}|${serializedJson.length}|${serializedJson}`;
}

async function encodeMerkleCardCached(
  payload: unknown,
  serializedJson: string,
  manifestHash: string | null,
  fetcher: MerkleObjectFetcher,
  opts: Parameters<typeof encodeMerkleCardInWorker>[3],
): Promise<EncodedMerkleCardResult> {
  const key = makeMerkleEncodeCacheKey(manifestHash, serializedJson);
  const hit = merkleEncodeCache.get(key);
  if (hit) {
    // Refresh LRU order and return instantly (0 ms Worker round-trip).
    merkleEncodeCache.delete(key);
    merkleEncodeCache.set(key, hit);
    return hit;
  }
  const res = await encodeMerkleCardInWorker(payload, manifestHash, fetcher, opts);
  merkleEncodeCache.set(key, res);
  if (merkleEncodeCache.size > MAX_MERKLE_ENCODE_CACHE) {
    const oldest = merkleEncodeCache.keys().next().value;
    if (oldest !== undefined) merkleEncodeCache.delete(oldest);
  }
  return res;
}

/* ---------- Budget Fitting Pipeline ---------- */

export interface ApplyBudgetFitParams {
  state: ComposerState;
  qrPrefix: string;
  baseHref?: string;
  onCodecBusy?: (message: string | null) => void;
  isStale?: () => boolean;
}

/**
 * Evaluates sender-side QR budget steps (`fitToBudget` / manual override) against
 * `state.originalJsonText` without mutating the DOM. Returns `null` when superseded (`isStale`).
 */
export async function applyBudgetFit(params: ApplyBudgetFitParams): Promise<BudgetUiAnalysis | null> {
  const { state, qrPrefix, baseHref, onCodecBusy, isStale } = params;
  const codecName = activeCodecName(state);
  const steps = getBudgetStepsForCodec(codecName);
  const dom = findDomainPreset(state.presetId);
  const linkMode = effectiveLinkMode(state);

  if (!steps) return null;

  let originalModel: unknown;
  try {
    originalModel = JSON.parse(state.originalJsonText);
  } catch (e) {
    throw new Error(`Cannot check QR size budget — invalid JSON: ${(e as Error).message}`);
  }

  let baseModel: unknown = originalModel;
  if (dom) {
    if (!originalModel || typeof originalModel !== "object" || Array.isArray(originalModel)) {
      throw new Error(`Expected a JSON object for ${dom.codecName}.`);
    }
    if ("shlink" in (originalModel as Record<string, unknown>)) {
      const copy = { ...(originalModel as Record<string, unknown>) };
      delete copy.shlink;
      baseModel = copy;
    }
  } else {
    const rawBundle = extractFhirBundle(originalModel);
    if (!rawBundle) {
      throw new Error('Expected a FHIR Bundle JSON object with "resourceType": "Bundle" and an "entry" array.');
    }
    baseModel = { bundle: rawBundle };
  }

  const codecRef: CodecRef = { id: MERKLE_CODEC_ID };
  const fetcher = getComposeMerkleFetcher(baseHref);
  const targetDomain = dom ? dom.codecName : state.merkleManifestDomain;
  const manifestPin = MERKLE_COMPOSE_CONFIG.manifests.find((m) => m.domain === targetDomain);
  const manifestHash = !manifestPin || manifestPin.domain === "a0-baseline" ? null : manifestPin.sha256;
  const packLabel = dom ? dom.codecName : (manifestPin?.domain ?? "a0-baseline");
  const encoderOpts = resolveComposeEncoderOpts(baseHref);
  const totalTrials = steps.length + 1;
  let completedTrials = 0;

  const emitBusy = (msg: string | null) => {
    if (!isStale?.()) onCodecBusy?.(msg);
  };
  const onWorkerProgress = (ev: MerkleWorkerProgress) => {
    if (isStale?.()) return;
    if (ev.stage === "encoding" && completedTrials > 0) {
      const stepNum = Math.min(totalTrials, completedTrials + 1);
      emitBusy(`Testing QR budget in Worker (${stepNum}/${totalTrials})…`);
      return;
    }
    emitBusy(formatComposeWorkerProgress(packLabel, ev));
  };

  emitBusy(`Preparing ${packLabel} budget check in Worker…`);

  let encodeCardBytes: (m: unknown) => Uint8Array | Promise<Uint8Array>;
  if (dom) {
    const origCompact = JSON.stringify(baseModel);
    const fastOrigCardBytes = !computeJsonDirty(state.presetId, state.originalJsonText)
      ? pack({ codec: codecRef, input: b64ToBytes(dom.inputB64) })
      : null;

    encodeCardBytes = async (m: unknown) => {
      const mObj = m as Record<string, unknown>;
      const encodePayload = mObj && mObj.resourceType === "Bundle" ? { bundle: mObj } : m;
      const serialized = JSON.stringify(encodePayload);
      if (fastOrigCardBytes && JSON.stringify(m) === origCompact) {
        completedTrials++;
        return fastOrigCardBytes;
      }
      const enc = await encodeMerkleCardCached(encodePayload, serialized, manifestHash, fetcher, {
        a0BaselineHash: MERKLE_COMPOSE_CONFIG.a0BaselineHash || undefined,
        encoderOpts,
        onWorkerProgress,
      });
      completedTrials++;
      return pack({ codec: codecRef, input: enc.bytes });
    };
  } else {
    encodeCardBytes = async (m: unknown) => {
      const env = m as { bundle?: any; shlink?: any };
      const policy = buildPreparePolicy(state);
      const prepared = env.bundle
        ? (await prepareBundleInWorker(env.bundle, policy, { encoderOpts, onWorkerProgress })).bundle
        : undefined;
      const payload = prepared ? { ...env, bundle: prepared } : env;
      const serialized = JSON.stringify(payload);
      const enc = await encodeMerkleCardCached(payload, serialized, manifestHash, fetcher, {
        a0BaselineHash: MERKLE_COMPOSE_CONFIG.a0BaselineHash || undefined,
        encoderOpts,
        onWorkerProgress,
      });
      completedTrials++;
      return pack({ codec: codecRef, input: enc.bytes });
    };
  }

  const reserveShlinkBytes = estimateShlinkReserveBytes(state);
  const targetQrVersion = state.budgetTarget === "off" ? null : state.budgetTarget;

  let analysis: BudgetUiAnalysis;
  try {
    analysis = await computeBudgetAnalysis({
      codecName,
      originalModel: baseModel,
      steps,
      encodeCardBytes,
      mode: state.budgetMode,
      targetQrVersion,
      manualStepIds: state.budgetManualStepIds,
      reserveShlinkBytes,
      reserveOnOriginal: linkMode === "summary-with-link",
      viewerPrefix: qrPrefix,
    });
  } finally {
    emitBusy(null);
  }

  if (isStale?.()) return null;
  return analysis;
}

/* ---------- Core Composition, SHL Binding & Live Signing Pipeline ---------- */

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

/** Converts Compose UI prepare toggles into a canonical `PreparePolicy` for `src/prepare.ts`. */
export function buildPreparePolicy(state: Pick<
  ComposerState,
  "prepareMode" | "preserveIds" | "stripEmptyMeta" | "stripGeneratedNarratives"
>): PreparePolicy {
  if (state.prepareMode === "verbatim") {
    return { ...VERBATIM_PREPARE_POLICY, mode: "verbatim" };
  }
  return {
    mode: "compact",
    refs: state.preserveIds ? "preserve" : "resourceIndex",
    stripIds: !state.preserveIds,
    stripEmptyMeta: state.stripEmptyMeta,
    stripGeneratedNarratives: state.stripGeneratedNarratives,
  };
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
  if (ev.stage === "preparing") {
    return `Preparing FHIR bundle in Worker…`;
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

function mergeBudgetIntoThinningReport(
  report: ThinningReport,
  budgetResult: ComposerState["budgetResult"],
): ThinningReport {
  if (!budgetResult || budgetResult.appliedSteps.length === 0) return report;
  const rowById = new Map(budgetResult.rows.map((r) => [r.step.id, r]));
  const budgetChanges = budgetResult.appliedSteps.map((s) => ({
    category: "budget-step" as const,
    action: s.label,
    count: 1,
    reason: rowById.get(s.id)?.receipt || s.description,
  }));
  const budgetReceipts = budgetResult.appliedSteps
    .map((s) => rowById.get(s.id)?.receipt || s.label)
    .filter((x) => x.length > 0);
  return {
    ...report,
    mode: "thinned",
    changed: true,
    changes: [...report.changes, ...budgetChanges],
    receipts: [...report.receipts, ...budgetReceipts],
  };
}

interface BuiltInner {
  codecRef: CodecRef;
  innerBody: Uint8Array;
  codecRefBytes: number;
  shlinkBytes: number;
  origFhirBytes: number;
  entries: number;
  offlineSummary: string;
  preparedJsonBytes: number;
  prepareStats: PrepareStats;
  thinningReport?: ThinningReport;
  merkle?: MerkleComposeMeta;
  compressionLabel: "zstd-wasm" | "merkle-wasm" | "domain" | "domain-wasm" | "link-only";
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
    `shc2-compose-local-shl-v1|${state.presetId}|${target.id}|${mode}|${state.preserveIds ? "p" : "r"}|${label}|`,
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
): Promise<BuiltInner> {
  const zeroStats: PrepareStats = { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 };
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const target = findShlTarget(state.shlTargetId);
  const linkMode = effectiveLinkMode(state);
  const label = state.shlLabel.trim().slice(0, 128);

  // Universal Link-only card (zero inline health data, compact 1-byte shc2-merkle codec ref)
  if (linkMode === "link-only") {
    const { activeShlink, boundShlRequest, staticShlInfo } = await resolveActiveShlink(
      state,
      new Uint8Array(0),
      target,
      "link-only",
      label,
    );
    const fetcher = getComposeMerkleFetcher(baseHref);
    fetcher.resetTelemetry();
    const encoderOpts = resolveComposeEncoderOpts(baseHref);
    const reportBusy = (msg: string | null) => {
      if (!isStale?.()) onCodecBusy?.(msg);
    };
    reportBusy("Encoding link-only card in Worker…");
    let encRes;
    try {
      encRes = await encodeMerkleCardInWorker({ shlink: activeShlink! }, null, fetcher, {
        a0BaselineHash: MERKLE_COMPOSE_CONFIG.a0BaselineHash || undefined,
        encoderOpts,
        onWorkerProgress: (ev) => reportBusy(formatComposeWorkerProgress("link-only", ev)),
      });
    } finally {
      reportBusy(null);
    }
    const codecRef: CodecRef = { id: MERKLE_CODEC_ID };
    const innerBody = packInnerBody({ codec: codecRef, input: encRes.bytes });
    return {
      codecRef,
      innerBody,
      codecRefBytes: 1,
      shlinkBytes: Math.max(0, encRes.bytes.length - 1),
      origFhirBytes: 0,
      entries: 0,
      offlineSummary: "Link-only card (no inline health data)",
      preparedJsonBytes: 0,
      prepareStats: zeroStats,
      compressionLabel: "link-only",
      wasmEncodeMs: Math.max(1, Math.round(encRes.milliseconds)),
      boundShlRequest,
      staticShlInfo,
    };
  }

  // Domain preset (all 14 clinical domains encoded via unified shc2-merkle-encode.wasm + MKV1 domain pack)
  if (dom) {
    const codecRef: CodecRef = { id: MERKLE_CODEC_ID };
    const codecRefBytes = 1;
    const manifestPin = MERKLE_COMPOSE_CONFIG.manifests.find((m) => m.domain === dom.codecName);
    const manifestHash = manifestPin?.sha256 ?? null;

    // Instant zero-network fast path when no link is attached and the preset model is unmodified
    if (linkMode === "off" && !state.jsonDirty) {
      const input = b64ToBytes(dom.inputB64);
      const innerBody = packInnerBody({ codec: codecRef, input });
      return {
        codecRef,
        innerBody,
        codecRefBytes,
        shlinkBytes: 0,
        origFhirBytes: dom.fhirBytes,
        entries: dom.entries,
        offlineSummary: dom.offlineSummary,
        preparedJsonBytes: dom.fhirBytes,
        prepareStats: zeroStats,
        merkle: manifestPin
          ? {
              manifestDomain: manifestPin.domain,
              manifestId: manifestPin.id,
              manifestHash: manifestPin.sha256,
              hashModeName: "full32",
              cacheHits: 0,
              networkFetches: 0,
              bytesFetched: 0,
              objectCount: 0,
            }
          : undefined,
        compressionLabel: "merkle-wasm",
        wasmEncodeMs: null,
        boundShlRequest: null,
        staticShlInfo: null,
      };
    }

    // Live in-browser shc2-merkle-encode.wasm path (for embedded shlink AND/OR live model JSON edits)
    let parsedModel: unknown;
    try {
      parsedModel = JSON.parse(state.jsonText);
    } catch (e) {
      throw new Error(`Invalid JSON: ${(e as Error).message}`);
    }
    if (!parsedModel || typeof parsedModel !== "object" || Array.isArray(parsedModel)) {
      throw new Error(`Expected a JSON object for ${dom.codecName}.`);
    }
    const cleanModel: Record<string, unknown> = { ...(parsedModel as Record<string, unknown>) };
    delete cleanModel.shlink;
    const isBareBundle = cleanModel.resourceType === "Bundle";
    const cleanModelJson = JSON.stringify(cleanModel);
    const contentSeedBytes = utf8.encode(cleanModelJson);

    const { activeShlink, boundShlRequest, staticShlInfo } = await resolveActiveShlink(
      state,
      contentSeedBytes,
      target,
      linkMode,
      label,
    );

    const fetcher = getComposeMerkleFetcher(baseHref);
    fetcher.resetTelemetry();
    const encoderOpts = resolveComposeEncoderOpts(baseHref);
    const reportBusy = (msg: string | null) => {
      if (!isStale?.()) onCodecBusy?.(msg);
    };
    reportBusy(`Loading ${dom.codecName} pack & encoding in Worker…`);

    const baseEncodeInput = isBareBundle ? { bundle: cleanModel } : cleanModel;
    const encodeInputObj = activeShlink ? { ...baseEncodeInput, shlink: activeShlink } : baseEncodeInput;
    const encodeInputSerialized = JSON.stringify(encodeInputObj);
    let encRes;
    try {
      encRes = await encodeMerkleCardCached(
        encodeInputObj,
        encodeInputSerialized,
        manifestHash,
        fetcher,
        {
          a0BaselineHash: MERKLE_COMPOSE_CONFIG.a0BaselineHash || undefined,
          encoderOpts,
          onWorkerProgress: (ev) => reportBusy(formatComposeWorkerProgress(dom.codecName, ev)),
        },
      );
    } finally {
      reportBusy(null);
    }

    const shlinkBytes = activeShlink ? estimateShlinkWireBytes(activeShlink) : 0;
    const bundleObj = isBareBundle ? cleanModel : (cleanModel.bundle as { entry?: unknown[] } | undefined);
    const origFhirBytes = state.jsonDirty ? contentSeedBytes.length : dom.fhirBytes;
    const entries =
      state.jsonDirty && Array.isArray(bundleObj?.entry) ? bundleObj.entry.length : dom.entries;

    const innerBody = packInnerBody({ codec: codecRef, input: encRes.bytes });
    const thinnedSteps = state.budgetResult?.appliedSteps.length ?? 0;
    const offlineSummary =
      thinnedSteps > 0
        ? `Trimmed ${dom.codecName} card (${countFmt.format(entries)} FHIR entries)`
        : state.loadedExternalSample
          ? `${state.loadedExternalSample.title || state.loadedExternalSample.sample} (${countFmt.format(entries)} FHIR entries)`
          : state.jsonDirty
            ? `Edited ${dom.codecName} card (${countFmt.format(entries)} FHIR entries)`
            : dom.offlineSummary;

    return {
      codecRef,
      innerBody,
      codecRefBytes,
      shlinkBytes,
      origFhirBytes,
      entries,
      offlineSummary,
      preparedJsonBytes: origFhirBytes,
      prepareStats: zeroStats,
      merkle: {
        manifestDomain: manifestPin?.domain ?? "a0-baseline",
        manifestId: encRes.manifest?.id ?? manifestPin?.id ?? "shc2-a0-baseline-v1",
        manifestHash: encRes.header.manifestHash ?? manifestHash,
        hashModeName: encRes.header.hashModeName,
        cacheHits: encRes.telemetry.cacheHits,
        networkFetches: encRes.telemetry.networkFetches,
        bytesFetched: encRes.telemetry.bytesFetched,
        objectCount: encRes.telemetry.resolvedObjects.length,
      },
      compressionLabel: "merkle-wasm",
      wasmEncodeMs: Math.max(1, Math.round(encRes.milliseconds)),
      boundShlRequest,
      staticShlInfo,
    };
  }

  // Baseline / Custom FHIR R4-R6 JSON — supports Verbatim vs Prepared (`prepare()`) + Merkle-v1 or Generic v3
  let parsedInput: unknown;
  try {
    parsedInput = JSON.parse(state.jsonText);
  } catch (e) {
    throw new Error(`Invalid JSON: ${(e as Error).message}`);
  }
  const parsedBundle = extractFhirBundle(parsedInput);
  if (!parsedBundle) {
    throw new Error('Expected a FHIR Bundle JSON object with "resourceType": "Bundle" and an "entry" array.');
  }

  const contentSeedBytes = utf8.encode(JSON.stringify(parsedBundle));
  const origFhirBytes = contentSeedBytes.length;
  const entries = parsedBundle.entry.length;
  const preparePolicy = buildPreparePolicy(state);

  // Unified Merkle-v1 encoder path (`shc2-merkle-encode.wasm` + content-addressed MKV1 manifest packs)
  const manifestPin = MERKLE_COMPOSE_CONFIG.manifests.find(
    (m) => m.domain === state.merkleManifestDomain,
  );
  const isA0 = !manifestPin || manifestPin.domain === "a0-baseline";
  const manifestHash = isA0 ? null : manifestPin.sha256;
  const packLabel = isA0 ? "a0-baseline" : manifestPin.domain;
  const encoderOpts = resolveComposeEncoderOpts(baseHref);
  const reportBusy = (msg: string | null) => {
    if (!isStale?.()) onCodecBusy?.(msg);
  };
  const onWorkerProgress = (ev: MerkleWorkerProgress) => reportBusy(formatComposeWorkerProgress(packLabel, ev));

  let encRes;
  let preparedRes;
  let thinningReport: ThinningReport;
  let preparedJsonBytes: number;
  let prepareStats: PrepareStats;
  let activeShlink: EmbeddedLink | undefined;
  let boundShlRequest: BoundShlRequest | null;
  let staticShlInfo: LinkedRecordInfo | null;

  reportBusy(
    isA0
      ? "Preparing & encoding card in Worker (A0 baseline)…"
      : `Loading ${packLabel} pack & encoding in Worker…`,
  );
  try {
    preparedRes = await prepareBundleInWorker(parsedBundle, preparePolicy, {
      encoderOpts,
      onWorkerProgress,
    });
    thinningReport = mergeBudgetIntoThinningReport(preparedRes.thinningReport, state.budgetResult);
    preparedJsonBytes = thinningReport.preparedBytes;
    prepareStats = {
      rewrittenEntries: thinningReport.rewrittenEntries,
      rewrittenRefs: thinningReport.rewrittenRefs,
      strippedIds: thinningReport.strippedIds,
      savedBytes: thinningReport.savedBytes,
    };

    const resolvedShl = await resolveActiveShlink(
      state,
      contentSeedBytes,
      target,
      linkMode,
      label,
    );
    activeShlink = resolvedShl.activeShlink;
    boundShlRequest = resolvedShl.boundShlRequest;
    staticShlInfo = resolvedShl.staticShlInfo;

    const encodeInputObj = activeShlink
      ? { bundle: preparedRes.bundle, shlink: activeShlink }
      : { bundle: preparedRes.bundle };

    const fetcher = getComposeMerkleFetcher(baseHref);
    fetcher.resetTelemetry();

    encRes = await encodeMerkleCardInWorker(encodeInputObj, manifestHash, fetcher, {
      a0BaselineHash: MERKLE_COMPOSE_CONFIG.a0BaselineHash || undefined,
      encoderOpts,
      onWorkerProgress,
    });
  } finally {
    reportBusy(null);
  }

  const codecRef: CodecRef = { id: MERKLE_CODEC_ID };
  const innerBody = packInnerBody({ codec: codecRef, input: encRes.bytes });
  const shlinkBytes = activeShlink ? estimateShlinkWireBytes(activeShlink) : 0;

  return {
    codecRef,
    innerBody,
    codecRefBytes: 1,
    shlinkBytes,
    origFhirBytes,
    entries,
    offlineSummary: gen
      ? state.jsonDirty
        ? `Edited ${gen.offlineSummary} (${countFmt.format(entries)} entries)`
        : gen.offlineSummary
      : `Custom FHIR Bundle (${countFmt.format(entries)} ${entries === 1 ? "entry" : "entries"})`,
    preparedJsonBytes,
    prepareStats,
    thinningReport,
    merkle: {
      manifestDomain: isA0 ? "a0-baseline" : manifestPin.domain,
      manifestId: encRes.manifest?.id ?? (isA0 ? "shc2-a0-baseline-v1" : manifestPin.id),
      manifestHash:
        encRes.header.manifestHash ??
        (isA0 ? MERKLE_COMPOSE_CONFIG.a0BaselineHash || null : manifestPin.sha256),
      hashModeName: encRes.header.hashModeName,
      cacheHits: encRes.telemetry.cacheHits,
      networkFetches: encRes.telemetry.networkFetches,
      bytesFetched: encRes.telemetry.bytesFetched,
      objectCount: encRes.telemetry.resolvedObjects.length,
    },
    compressionLabel: "merkle-wasm",
    wasmEncodeMs: Math.max(1, Math.round(encRes.milliseconds)),
    boundShlRequest,
    staticShlInfo,
  };
}

export interface ComposeCardParams {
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
    built = await buildInnerPayload(state, baseHref, onCodecBusy, isStale);
  } catch (e) {
    throw new ComposePipelineError("payload", (e as Error).message);
  }
  if (isStale?.()) return null;

  const { codecRef, innerBody, codecRefBytes, shlinkBytes, boundShlRequest } = built;
  const payloadBytes = Math.max(0, innerBody.length - codecRefBytes - shlinkBytes);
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

  let qr: QrCode | null = null;
  if (qrL !== null) {
    try {
      qr = encodeQr(
        [
          { mode: "byte", data: qrPrefix },
          { mode: "numeric", data: digits },
        ],
        { ecLevel: "L" },
      );
    } catch {
      qr = null;
    }
  }

  const isLinkOnly = qr === null;
  const linkText = toLinkText(cardBytes, siteRootUrl + "#");
  const viewerHref = toLinkText(cardBytes, "../view/#");

  return {
    cardBytes,
    innerBody,
    authBytes,
    codecRefBytes,
    shlinkBytes,
    payloadBytes,
    checkBytes,
    origFhirBytes: built.origFhirBytes,
    entries: built.entries,
    offlineSummary: built.offlineSummary,
    preparedJsonBytes: built.preparedJsonBytes,
    prepareStats: built.prepareStats,
    ...(built.thinningReport ? { thinningReport: built.thinningReport } : {}),
    ...(built.merkle ? { merkle: built.merkle } : {}),
    compressionLabel: built.compressionLabel,
    wasmEncodeMs: built.wasmEncodeMs,
    qr,
    qrL,
    qrM,
    digits,
    linkText,
    viewerHref,
    isLinkOnly,
    signMs,
    bucket,
    linkedRecord,
  };
}
