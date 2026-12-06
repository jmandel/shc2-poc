/**
 * compose/src/main.ts — Zero-server interactive SMART Health Cards Lab Card Composer.
 *
 * Runs 100% locally in the browser:
 *  - Baseline codec (`fhir-generic`, FHIR R4–R6) presets with pre-compressed Zstd-19+112K
 *    (both `resource:#` rewritten and `preserveIds`) plus live in-browser WASM `shc_encode`
 *    (`../codecs/sha256/<sha256>.wasm`, Zstd-19 + embedded 112 KiB FHIR dict) + `prepareBundle`
 *    for any edited/custom FHIR R4–R6 Bundle and `fitToBudget`
 *  - All 14 hash-addressed domain codecs (`cycle-log` + 13 additional clinical domain codecs)
 *    with instant pre-encoded fast path AND on-demand browser WASM `shc_encode`
 *    (`../codecs/sha256/<sha256>.wasm`) for live model editing and embedded SMART Health Links
 *  - Universal embedded link composer (`No link` / `Summary with link` / `Link-only card`)
 *    across all 15 codecs with live in-browser signing & card-binding (`BIND_TO_CARD`) to
 *    `localStorage` (`shc2-demo-shl:local-*`)
 *  - Live browser FIPS 204 ML-DSA-65 signing via `verify/ml-dsa-65-demo-signer.wasm` +
 *    `verify/demo-key.jwk.json` and WebCrypto ES384: Unsigned, Hash-listed (with live
 *    revocation, localStorage publish, and download), Signed QR (ES384), and Signed card
 *    (ML-DSA-65 link text `shc2:/b/`)
 *  - Seamless `?codec=<name>&sample=<sample>` and `?from=view` (`sessionStorage`) handoff
 */
import {
  DEMO_ES384_KID_PREFIX8_HEX,
  DEMO_ES384_PRIVATE_JWK,
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  DOMAIN_PRESETS,
  FHIR_GENERIC_WASM_SHA256,
  GENERIC_PRESETS,
  SHL_TARGETS,
  type DomainPreset,
  type GenericPreset,
  type ShlTargetPreset,
} from "./generated/presets.ts";
import {
  encodeShlinkBits,
  FLAG_HAS_BUNDLE,
  FLAG_HAS_SHLINK,
} from "../../codecs/fhir-generic/wire.ts";
import { prepareBundle, type PrepareStats } from "../../codecs/fhir-generic/prepare.ts";
import {
  AUTH_ALG,
  BIND_TO_CARD,
  ENVELOPE_HASH_LISTED,
  ENVELOPE_SIGNED,
  ES384_SIG_BYTES,
  pack,
  packAuthHashCheck,
  packInnerBody,
  type CodecRef,
} from "../../src/card.ts";
import {
  computeSaltedCardHash,
  kidPrefix8,
  signCardInline,
  type HashBucketPayload,
} from "../../src/auth.ts";
import { hex, sha256 } from "../../src/host.ts";
import {
  b64uEncode,
  encryptShlJwe,
  type EmbeddedLink,
} from "../../src/shl.ts";
import {
  encodeQr,
  qrDataCapacityBits,
  qrSegmentsBitLength,
  qrToSvg,
  type QrCode,
  type QrSegment,
} from "../../src/qr.ts";
import type { FromBundleProcessor, FromBundleResult } from "../../src/from-bundle.ts";
import { IPS_FROM_BUNDLE } from "../../codecs/ips-full/from-bundle.ts";
import { BP_SMBP_FROM_BUNDLE } from "../../codecs/bp-smbp/from-bundle.ts";
import { CGM_AGP_FROM_BUNDLE } from "../../codecs/cgm-agp/from-bundle.ts";

const FROM_BUNDLE_PROCESSORS: readonly FromBundleProcessor<any>[] = [
  IPS_FROM_BUNDLE,
  BP_SMBP_FROM_BUNDLE,
  CGM_AGP_FROM_BUNDLE,
];

function detectFromBundleMatch(jsonText: string): { processor: FromBundleProcessor<any>; score: number; parsed: unknown } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || (parsed as any).resourceType !== "Bundle") return null;
  let best: { processor: FromBundleProcessor<any>; score: number; parsed: unknown } | null = null;
  for (const processor of FROM_BUNDLE_PROCESSORS) {
    try {
      const score = processor.canProject(parsed);
      if (score >= 50 && (!best || score > best.score)) {
        best = { processor, score, parsed };
      }
    } catch {
      // ignore processor check failure on malformed inputs
    }
  }
  return best;
}
import { bytesToDigits, SCHEME, toLinkText } from "../../src/transport.ts";
import {
  decodeMlDsa65PrivateKey,
  ML_DSA_65_DEMO_SIGNER_WASM_SHA256,
  ML_DSA_65_SIG_BYTES,
  signCardInlineBrowser,
  signHashBucketBrowser,
  type AkpPrivateJwk,
} from "../../verify/demo-signer.ts";
import {
  BUDGET_TARGETS,
  classifyStepLossBadge,
  computeBudgetAnalysis,
  getBudgetStepsForCodec,
  type BudgetMode,
  type BudgetTarget,
  type BudgetUiAnalysis,
} from "./budget-ui.ts";

/* ---------- Constants & Utilities ---------- */

const DOMAIN_CODEC_COUNT = new Set(DOMAIN_PRESETS.map((d) => d.codecName)).size;
const CUSTOM_ID = "custom";
const CUSTOM_STARTER_JSON = JSON.stringify(
  {
    resourceType: "Bundle",
    type: "collection",
    timestamp: "2026-04-15T10:00:00Z",
    entry: [
      {
        fullUrl: "https://clinic.example.org/fhir/Patient/pat-demo-42",
        resource: {
          resourceType: "Patient",
          id: "pat-demo-42",
          name: [{ family: "Rivera", given: ["Elena"] }],
          birthDate: "1986-07-19",
          gender: "female",
        },
      },
      {
        fullUrl: "https://clinic.example.org/fhir/Observation/obs-a1c-42",
        resource: {
          resourceType: "Observation",
          id: "obs-a1c-42",
          status: "final",
          code: {
            coding: [
              {
                system: "http://loinc.org",
                code: "4548-4",
                display: "Hemoglobin A1c/Hemoglobin.total in Blood",
              },
            ],
          },
          subject: { reference: "https://clinic.example.org/fhir/Patient/pat-demo-42" },
          effectiveDateTime: "2026-04-10",
          valueQuantity: { value: 5.6, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
        },
      },
    ],
  },
  null,
  2,
);

const utf8 = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8", { fatal: false });
const countFmt = new Intl.NumberFormat("en-US");

const DEMO_BUCKET_PREFIX = "shc2-demo-bucket:";
const DEMO_SHL_PREFIX = "shc2-demo-shl:";
const COMPOSE_HANDOFF_KEY = "shc2:compose-handoff";
const DEMO_STORAGE_MAX_ENTRIES = 8;
const DEMO_STORAGE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${countFmt.format(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 100 ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtHexByte(b: number): string {
  return `0x${b.toString(16).padStart(2, "0")}`;
}

function b64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hexToBytes(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function siteRoot(): string {
  return new URL("../", location.href).href.replace(/#.*$/, "");
}

function viewRoot(): string {
  return new URL("../view/", location.href).href.replace(/#.*$/, "");
}

function qrDigitCount(cardBytes: number): number {
  const full = Math.floor(cardBytes / 7);
  const rem = cardBytes % 7;
  const tailDigits = rem === 0 ? 0 : [0, 3, 5, 8, 10, 13, 15][rem]!;
  return full * 17 + tailDigits;
}

function qrVersionForCardBytes(cardBytes: number, prefix: string, ecLevel: "L" | "M"): number | null {
  const digits = qrDigitCount(cardBytes);
  const segs: QrSegment[] = [
    { mode: "byte", data: prefix },
    { mode: "numeric", data: "0".repeat(digits) },
  ];
  for (let v = 1; v <= 40; v++) {
    if (qrSegmentsBitLength(segs, v) <= qrDataCapacityBits(v, ecLevel)) return v;
  }
  return null;
}

/** Exact authentication wrapper overhead (excluding the universal 2-byte check) for `DEMO_ISSUER`. */
function computeWrapperOverheads(): { hashListBytes: number; signedEs384Bytes: number; signedBytes: number } {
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

/* ---------- localStorage Demo Store (2-hour TTL + Max-8 LRU) ---------- */

interface StoredDemoMeta {
  key: string;
  savedAt: number;
  expiresAt: number;
}

function listLiveDemoEntries(prefix: string, now = Date.now()): StoredDemoMeta[] {
  if (typeof localStorage === "undefined") return [];
  const live: StoredDemoMeta[] = [];
  const expired: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      const raw = localStorage.getItem(key);
      if (!raw) {
        expired.push(key);
        continue;
      }
      let savedAt = 0;
      let expiresAt = Infinity;
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed?.savedAt === "number") savedAt = parsed.savedAt;
        if (typeof parsed?.expiresAt === "number") expiresAt = parsed.expiresAt;
      } catch {
        // Legacy raw entry: evict oldest first when over cap
      }
      if (expiresAt <= now) {
        expired.push(key);
      } else {
        live.push({ key, savedAt, expiresAt });
      }
    }
    for (const k of expired) localStorage.removeItem(k);
  } catch {
    return [];
  }
  return live;
}

function pruneDemoNamespace(prefix: string, keepKey: string, now = Date.now()): void {
  if (typeof localStorage === "undefined") return;
  const live = listLiveDemoEntries(prefix, now);
  if (live.length <= DEMO_STORAGE_MAX_ENTRIES) return;
  live.sort((a, b) => a.savedAt - b.savedAt);
  let excess = live.length - DEMO_STORAGE_MAX_ENTRIES;
  for (const entry of live) {
    if (excess <= 0) break;
    if (entry.key === keepKey) continue;
    try {
      localStorage.removeItem(entry.key);
    } catch {
      // ignore storage errors during eviction
    }
    excess--;
  }
}

function saveDemoBucket(prefix: string, jws: string, bucketJson: string): boolean {
  if (typeof localStorage === "undefined") return false;
  const now = Date.now();
  const key = `${DEMO_BUCKET_PREFIX}${prefix}`;
  listLiveDemoEntries(DEMO_BUCKET_PREFIX, now);
  listLiveDemoEntries(DEMO_SHL_PREFIX, now);
  const payload = JSON.stringify({
    jws,
    bucketJson,
    savedAt: now,
    expiresAt: now + DEMO_STORAGE_TTL_MS,
  });
  try {
    localStorage.setItem(key, payload);
    pruneDemoNamespace(DEMO_BUCKET_PREFIX, key, now);
    return true;
  } catch {
    return false;
  }
}

function saveDemoShl(slug: string, jwe: string): boolean {
  if (typeof localStorage === "undefined") return false;
  const now = Date.now();
  const key = `${DEMO_SHL_PREFIX}${slug}`;
  listLiveDemoEntries(DEMO_BUCKET_PREFIX, now);
  listLiveDemoEntries(DEMO_SHL_PREFIX, now);
  const payload = JSON.stringify({
    jwe,
    savedAt: now,
    expiresAt: now + DEMO_STORAGE_TTL_MS,
  });
  try {
    localStorage.setItem(key, payload);
    pruneDemoNamespace(DEMO_SHL_PREFIX, key, now);
    return true;
  } catch {
    return false;
  }
}

function countDemoStorage(): { buckets: number; shls: number; total: number } {
  const now = Date.now();
  const buckets = listLiveDemoEntries(DEMO_BUCKET_PREFIX, now).length;
  const shls = listLiveDemoEntries(DEMO_SHL_PREFIX, now).length;
  return { buckets, shls, total: buckets + shls };
}

function clearDemoStorage(): number {
  if (typeof localStorage === "undefined") return 0;
  const keys: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(DEMO_BUCKET_PREFIX) || k.startsWith(DEMO_SHL_PREFIX))) {
        keys.push(k);
      }
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    return 0;
  }
  return keys.length;
}

/* ---------- Lazy Cached Browser ML-DSA-65 Demo Signer Loader ---------- */

interface SignerAssets {
  wasmBytes: Uint8Array;
  privKeyBytes: Uint8Array;
  kidPrefix: Uint8Array;
}

let signerAssetsPromise: Promise<SignerAssets> | null = null;

function loadSignerAssets(): Promise<SignerAssets> {
  return (signerAssetsPromise ??= (async () => {
    const wasmUrl = new URL("../verify/ml-dsa-65-demo-signer.wasm", location.href).href;
    const keyUrl = new URL("../verify/demo-key.jwk.json", location.href).href;
    const [wasmRes, keyRes] = await Promise.all([fetch(wasmUrl), fetch(keyUrl)]);
    if (!wasmRes.ok) {
      signerAssetsPromise = null;
      throw new Error(`Could not fetch ../verify/ml-dsa-65-demo-signer.wasm (HTTP ${wasmRes.status})`);
    }
    if (!keyRes.ok) {
      signerAssetsPromise = null;
      throw new Error(`Could not fetch ../verify/demo-key.jwk.json (HTTP ${keyRes.status})`);
    }
    const [wasmBuf, keyFile] = await Promise.all([wasmRes.arrayBuffer(), keyRes.json()]);
    const wasmBytes = new Uint8Array(wasmBuf);
    const digest = hex(await sha256(wasmBytes));
    if (digest !== ML_DSA_65_DEMO_SIGNER_WASM_SHA256) {
      signerAssetsPromise = null;
      throw new Error(
        `ml-dsa-65-demo-signer.wasm SHA-256 mismatch (expected ${ML_DSA_65_DEMO_SIGNER_WASM_SHA256.slice(0, 12)}…, got ${digest.slice(0, 12)}…)`,
      );
    }
    const jwk: AkpPrivateJwk = keyFile.privateJwk ?? keyFile;
    const privKeyBytes = decodeMlDsa65PrivateKey(jwk);
    const kidPrefix = await kidPrefix8(DEMO_ISSUER_KID);
    return { wasmBytes, privKeyBytes, kidPrefix };
  })());
}

let es384SignerPromise: Promise<{ privateKey: CryptoKey; kidPrefix: Uint8Array }> | null = null;

function loadEs384Signer(): Promise<{ privateKey: CryptoKey; kidPrefix: Uint8Array }> {
  return (es384SignerPromise ??= (async () => {
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      DEMO_ES384_PRIVATE_JWK,
      { name: "ECDSA", namedCurve: "P-384" },
      false,
      ["sign"],
    );
    return { privateKey, kidPrefix: hexToBytes(DEMO_ES384_KID_PREFIX8_HEX) };
  })());
}

async function generateDecoyHashes(prefix: string, realHashHex: string): Promise<string[]> {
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

/* ---------- Lazy Cached Browser Domain Codec WASM Loader & shc_encode ---------- */

const wasmModuleCache = new Map<string, WebAssembly.Module>();
const wasmLoadPromises = new Map<string, Promise<WebAssembly.Module>>();
const prettyModelCache = new Map<string, string>();

function prettyDomainModel(dom: DomainPreset): string {
  let cached = prettyModelCache.get(dom.id);
  if (cached !== undefined) return cached;
  try {
    cached = JSON.stringify(JSON.parse(dom.modelJson), null, 2);
  } catch {
    cached = dom.modelJson;
  }
  prettyModelCache.set(dom.id, cached);
  return cached;
}

function loadDomainCodecWasm(codecName: string, wasmSha256: string): Promise<WebAssembly.Module> {
  const ready = wasmModuleCache.get(wasmSha256);
  if (ready) return Promise.resolve(ready);
  const existing = wasmLoadPromises.get(wasmSha256);
  if (existing) return existing;

  const p = (async () => {
    const wasmUrl = new URL(`../codecs/sha256/${wasmSha256}.wasm`, location.href).href;
    const res = await fetch(wasmUrl);
    if (!res.ok) {
      throw new Error(`Could not fetch ../codecs/sha256/${wasmSha256}.wasm for ${codecName} (HTTP ${res.status})`);
    }
    const wasmBytes = new Uint8Array(await res.arrayBuffer());
    const digest = hex(await sha256(wasmBytes));
    if (digest !== wasmSha256) {
      throw new Error(
        `${codecName}.wasm SHA-256 mismatch (expected ${wasmSha256.slice(0, 12)}…, got ${digest.slice(0, 12)}…)`,
      );
    }
    const mod = await WebAssembly.compile(wasmBytes);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length > 0) {
      throw new Error(`${codecName}.wasm declares ${imports.length} unexpected WASM import(s)`);
    }
    wasmModuleCache.set(wasmSha256, mod);
    return mod;
  })();

  wasmLoadPromises.set(wasmSha256, p);
  p.catch(() => {
    wasmLoadPromises.delete(wasmSha256);
  });
  return p;
}

function callWasmCodec(
  mod: WebAssembly.Module,
  fnName: "shc_encode" | "shc_decode",
  input: Uint8Array,
): { status: number; bytes: Uint8Array; text: string; ms: number } {
  const inst = new WebAssembly.Instance(mod, {});
  const ex = inst.exports as {
    memory?: WebAssembly.Memory;
    shc_alloc?: (n: number) => number;
    shc_encode?: (p: number, n: number) => number;
    shc_decode?: (p: number, n: number) => number;
  };
  const fn = ex[fnName];
  if (!(ex.memory instanceof WebAssembly.Memory) || typeof ex.shc_alloc !== "function" || typeof fn !== "function") {
    throw new Error(`WASM codec does not export memory, shc_alloc, and ${fnName}`);
  }
  const t0 = performance.now();
  const inPtr = ex.shc_alloc(Math.max(input.length, 1)) >>> 0;
  if (inPtr === 0) throw new Error("WASM codec shc_alloc returned 0");
  if (input.length) new Uint8Array(ex.memory.buffer, inPtr, input.length).set(input);
  const rec = fn(inPtr, input.length) >>> 0;
  const ms = Math.max(1, Math.round(performance.now() - t0));
  const mem = ex.memory.buffer;
  if (rec === 0 || rec + 12 > mem.byteLength) {
    throw new Error(`WASM codec ${fnName} returned an out-of-bounds result record`);
  }
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  if (outPtr + outLen > mem.byteLength) {
    throw new Error(`WASM codec ${fnName} returned an out-of-bounds output buffer`);
  }
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const text = status !== 0 || fnName === "shc_decode" ? utf8Dec.decode(bytes) : "";
  return { status, bytes, text, ms };
}

/* ---------- Composer State ---------- */

type LinkMode = "off" | "summary-with-link" | "link-only";
type CardAuthType = "unsigned" | "hash-listed" | "signed-es384" | "signed";

interface HashListBucketInfo {
  prefix: string;
  hashHex: string;
  payload: HashBucketPayload;
  bucketJson: string;
  publishedLocal: boolean;
}

interface LinkedRecordInfo {
  mode: "bound-local" | "static-demo";
  slug: string | null;
  url: string;
  flag: string;
  remoteCodecName: string;
  remoteCardBytes: number | null;
  publishedLocal: boolean;
  signMs: number | null;
}

interface ComposedOutput {
  cardBytes: Uint8Array;
  innerBody: Uint8Array;
  authBytes: number;
  codecRefBytes: number;
  shlinkBytes: number;
  payloadBytes: number;
  checkBytes: number;
  origFhirBytes: number;
  entries: number;
  offlineSummary: string;
  preparedJsonBytes: number;
  prepareStats: PrepareStats;
  compressionLabel: "zstd" | "zstd-wasm" | "domain" | "domain-wasm" | "link-only";
  wasmEncodeMs: number | null;
  zstdSavedVsPreserve: number | null;
  qr: QrCode | null;
  qrL: number | null;
  qrM: number | null;
  digits: string;
  linkText: string;
  viewerHref: string;
  isLinkOnly: boolean;
  signMs: number | null;
  bucket: HashListBucketInfo | null;
  linkedRecord: LinkedRecordInfo | null;
}

interface ComposerState {
  presetId: string;
  preserveIds: boolean;
  originalJsonText: string;
  jsonText: string;
  jsonDirty: boolean;
  jsonError: string | null;
  budgetTarget: BudgetTarget;
  budgetMode: BudgetMode;
  budgetManualStepIds: string[];
  budgetResult: BudgetUiAnalysis | null;
  budgetBusy: boolean;
  budgetError: string | null;
  budgetStepsOpen: boolean;
  linkMode: LinkMode;
  shlTargetId: string;
  shlTargetCustomized: boolean;
  shlLabel: string;
  shlLabelCustomized: boolean;
  bindLocalShl: boolean;
  authType: CardAuthType;
  hashListSalt: Uint8Array;
  hashListRevoked: boolean;
  codecBusy: string | null;
  signingBusy: boolean;
  signingError: string | null;
  clearMessage: string | null;
  handoffBanner: string | null;
  loadedExternalSample: { codec: string; sample: string; title?: string } | null;
  pendingExternalSample: { codec: string; sample: string; title?: string } | null;
  projectionResult: FromBundleResult<any> | null;
  projectedFromFhirJson: string | null;
  openJsonOnMount: boolean;
  output: ComposedOutput | null;
}

function initialGenericPreset(): GenericPreset {
  return GENERIC_PRESETS[0]!;
}

function initialShlTarget(): ShlTargetPreset {
  return SHL_TARGETS.find((t) => t.id === "ips-ed-trauma") ?? SHL_TARGETS[0]!;
}

const state: ComposerState = {
  presetId: initialGenericPreset().id,
  preserveIds: false,
  originalJsonText: initialGenericPreset().rawJson,
  jsonText: initialGenericPreset().rawJson,
  jsonDirty: false,
  jsonError: null,
  budgetTarget: "off",
  budgetMode: "auto",
  budgetManualStepIds: [],
  budgetResult: null,
  budgetBusy: false,
  budgetError: null,
  budgetStepsOpen: false,
  linkMode: "off",
  shlTargetId: initialShlTarget().id,
  shlTargetCustomized: false,
  shlLabel: initialShlTarget().label,
  shlLabelCustomized: false,
  bindLocalShl: true,
  authType: "unsigned",
  hashListSalt: crypto.getRandomValues(new Uint8Array(16)),
  hashListRevoked: false,
  codecBusy: null,
  signingBusy: false,
  signingError: null,
  clearMessage: null,
  handoffBanner: null,
  loadedExternalSample: null,
  pendingExternalSample: null,
  projectionResult: null,
  projectedFromFhirJson: null,
  openJsonOnMount: false,
  output: null,
};

function findGenericPreset(id: string): GenericPreset | undefined {
  return GENERIC_PRESETS.find((p) => p.id === id);
}

function findDomainPreset(id: string): DomainPreset | undefined {
  return DOMAIN_PRESETS.find((p) => p.id === id);
}

function findShlTarget(id: string): ShlTargetPreset {
  return SHL_TARGETS.find((t) => t.id === id) ?? SHL_TARGETS[0]!;
}

function maybeSyncDefaultTargetForPreset(dom: DomainPreset | undefined, force = false): void {
  if (!dom?.defaultShlTargetId) return;
  if (!force && state.shlTargetCustomized) return;
  const target = SHL_TARGETS.find((t) => t.id === dom.defaultShlTargetId);
  if (!target) return;
  state.shlTargetId = target.id;
  if (force || !state.shlLabelCustomized) {
    state.shlLabel = target.label;
    if (force) state.shlLabelCustomized = false;
  }
}

function activeCodecName(): string {
  const dom = findDomainPreset(state.presetId);
  return dom ? dom.codecName : "fhir-generic";
}

function computeJsonDirty(jsonText: string): boolean {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  if (gen) return jsonText !== gen.rawJson;
  if (dom) return jsonText !== prettyDomainModel(dom);
  return true;
}

function isBudgetActive(): boolean {
  return state.budgetTarget !== "off" || state.budgetMode === "manual";
}

function resetBudgetState(restoreJson = false): void {
  budgetSeq++;
  state.budgetTarget = "off";
  state.budgetMode = "auto";
  state.budgetManualStepIds = [];
  state.budgetResult = null;
  state.budgetBusy = false;
  state.budgetError = null;
  if (restoreJson) {
    state.jsonText = state.originalJsonText;
    state.jsonDirty = computeJsonDirty(state.jsonText);
    const ed = document.getElementById("json-editor") as HTMLTextAreaElement | null;
    if (ed && ed.value !== state.jsonText) ed.value = state.jsonText;
  }
}

function estimateShlinkReserveBytes(): number {
  const gen = findGenericPreset(state.presetId);
  const effectiveLinkMode: LinkMode = gen?.shlinkOnly ? "link-only" : state.linkMode;
  if (effectiveLinkMode !== "summary-with-link") return 0;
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
    return Math.max(1, encodeShlinkBits(sampleLink).length);
  } catch {
    return 110;
  }
}

let budgetSeq = 0;

async function applyBudgetAndRecompute(): Promise<void> {
  const bSeq = ++budgetSeq;
  const codecName = activeCodecName();
  const steps = getBudgetStepsForCodec(codecName);
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const effectiveLinkMode: LinkMode = gen?.shlinkOnly ? "link-only" : state.linkMode;

  if (
    !steps ||
    effectiveLinkMode === "link-only" ||
    (state.budgetMode === "auto" && state.budgetTarget === "off")
  ) {
    state.budgetResult = null;
    state.budgetBusy = false;
    state.budgetError = null;
    state.jsonText = state.originalJsonText;
    state.jsonDirty = computeJsonDirty(state.jsonText);
    const ed = document.getElementById("json-editor") as HTMLTextAreaElement | null;
    if (ed && ed.value !== state.jsonText) ed.value = state.jsonText;
    await recompute();
    return;
  }

  state.budgetError = null;
  state.budgetBusy = true;
  renderBudgetPanel();

  let originalModel: unknown;
  try {
    originalModel = JSON.parse(state.originalJsonText);
  } catch (e) {
    if (bSeq !== budgetSeq) return;
    state.budgetBusy = false;
    state.budgetError = `Cannot evaluate QR budget — invalid JSON: ${(e as Error).message}`;
    renderBudgetPanel();
    return;
  }

  if (dom) {
    if (!originalModel || typeof originalModel !== "object" || Array.isArray(originalModel)) {
      if (bSeq !== budgetSeq) return;
      state.budgetBusy = false;
      state.budgetError = `Expected a JSON object for the ${dom.codecName} model.`;
      renderBudgetPanel();
      return;
    }
  } else {
    const b = originalModel as Record<string, unknown> | null;
    if (!b || typeof b !== "object" || b.resourceType !== "Bundle" || !Array.isArray(b.entry)) {
      if (bSeq !== budgetSeq) return;
      state.budgetBusy = false;
      state.budgetError = 'Expected a FHIR Bundle JSON object with "resourceType": "Bundle" and an "entry" array.';
      renderBudgetPanel();
      return;
    }
  }

  let baseModel: unknown = originalModel;
  if (dom && baseModel && typeof baseModel === "object" && !Array.isArray(baseModel) && "shlink" in baseModel) {
    const copy = { ...(baseModel as Record<string, unknown>) };
    delete copy.shlink;
    baseModel = copy;
  }

  try {
    let encodeCardBytes: (m: unknown) => Uint8Array | Promise<Uint8Array>;

    if (dom) {
      const codecRef: CodecRef = { sha256: hexToBytes(dom.wasmSha256) };
      const isCached = wasmModuleCache.has(dom.wasmSha256);
      if (!isCached) {
        state.codecBusy = `Loading ${dom.codecName}.wasm…`;
        renderDynamicRegions();
      }
      let mod: WebAssembly.Module;
      try {
        mod = await loadDomainCodecWasm(dom.codecName, dom.wasmSha256);
      } finally {
        if (bSeq === budgetSeq) {
          state.codecBusy = null;
        }
      }
      if (bSeq !== budgetSeq) return;

      const origCompact = JSON.stringify(baseModel);
      const fastOrigCardBytes = !computeJsonDirty(state.originalJsonText)
        ? pack({ codec: codecRef, input: b64ToBytes(dom.inputB64) })
        : null;

      encodeCardBytes = (m: unknown) => {
        const serialized = JSON.stringify(m);
        if (fastOrigCardBytes && serialized === origCompact) {
          return fastOrigCardBytes;
        }
        const enc = callWasmCodec(mod, "shc_encode", utf8.encode(serialized));
        if (enc.status !== 0) {
          throw new Error(
            `${dom.codecName}.wasm shc_encode refused (status ${enc.status}): ${enc.text || "invalid model input"}`,
          );
        }
        return pack({ codec: codecRef, input: enc.bytes });
      };
    } else {
      const codecRef: CodecRef = { id: 1 };
      const isCached = wasmModuleCache.has(FHIR_GENERIC_WASM_SHA256);
      if (!isCached) {
        state.codecBusy = "Loading fhir-generic.wasm…";
        renderDynamicRegions();
      }
      let mod: WebAssembly.Module;
      try {
        mod = await loadDomainCodecWasm("fhir-generic", FHIR_GENERIC_WASM_SHA256);
      } finally {
        if (bSeq === budgetSeq) {
          state.codecBusy = null;
        }
      }
      if (bSeq !== budgetSeq) return;

      const origCompact = JSON.stringify(baseModel);
      const unmodifiedGeneric = Boolean(gen && !gen.shlinkOnly && !computeJsonDirty(state.originalJsonText));
      let fastOrigCardBytes: Uint8Array | null = null;
      if (unmodifiedGeneric && gen) {
        const bundleWire = state.preserveIds ? b64ToBytes(gen.zstdPreservedB64) : b64ToBytes(gen.zstdRewrittenB64);
        const payload = new Uint8Array(1 + bundleWire.length);
        payload[0] = FLAG_HAS_BUNDLE;
        payload.set(bundleWire, 1);
        fastOrigCardBytes = pack({ codec: codecRef, input: payload });
      }

      encodeCardBytes = (m: unknown) => {
        const serialized = JSON.stringify(m);
        if (fastOrigCardBytes && serialized === origCompact) {
          return fastOrigCardBytes;
        }
        const prepared = prepareBundle(m as any, { preserveIds: state.preserveIds });
        const enc = callWasmCodec(mod, "shc_encode", utf8.encode(JSON.stringify(prepared.bundle)));
        if (enc.status !== 0) {
          throw new Error(
            `fhir-generic.wasm shc_encode refused (status ${enc.status}): ${enc.text || "invalid FHIR Bundle"}`,
          );
        }
        return pack({ codec: codecRef, input: enc.bytes });
      };
    }

    const reserveShlinkBytes = estimateShlinkReserveBytes();
    const qrPrefix = siteRoot() + "#" + SCHEME;
    const targetQrVersion = state.budgetTarget === "off" ? null : state.budgetTarget;

    const analysis = await computeBudgetAnalysis({
      codecName,
      originalModel: baseModel,
      steps,
      encodeCardBytes,
      mode: state.budgetMode,
      targetQrVersion,
      manualStepIds: state.budgetManualStepIds,
      reserveShlinkBytes,
      reserveOnOriginal: effectiveLinkMode === "summary-with-link",
      viewerPrefix: qrPrefix,
    });
    if (bSeq !== budgetSeq) return;

    state.budgetResult = analysis;
    state.budgetBusy = false;

    if (analysis.appliedSteps.length > 0) {
      state.jsonText = JSON.stringify(analysis.active.model, null, 2);
      state.jsonDirty = true;
      if (state.budgetMode === "auto") {
        state.budgetStepsOpen = true;
      }
    } else {
      state.jsonText = state.originalJsonText;
      state.jsonDirty = computeJsonDirty(state.jsonText);
    }

    const ed = document.getElementById("json-editor") as HTMLTextAreaElement | null;
    if (ed && ed.value !== state.jsonText) {
      ed.value = state.jsonText;
    }
  } catch (e) {
    if (bSeq !== budgetSeq) return;
    state.budgetBusy = false;
    state.codecBusy = null;
    state.budgetError = (e as Error).message;
    renderDynamicRegions();
    return;
  }

  await recompute();
}

/* ---------- Core Composition & Live Signing Pipeline ---------- */

let recomputeSeq = 0;

interface BoundShlRequest {
  slug: string;
  url: string;
  shlKey: Uint8Array;
  target: ShlTargetPreset;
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
  compressionLabel: "zstd" | "zstd-wasm" | "domain" | "domain-wasm" | "link-only";
  wasmEncodeMs: number | null;
  zstdSavedVsPreserve: number | null;
  boundShlRequest: BoundShlRequest | null;
  staticShlInfo: LinkedRecordInfo | null;
}

async function deriveLocalShl(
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
  contentSeedBytes: Uint8Array,
  target: ShlTargetPreset,
  effectiveLinkMode: LinkMode,
  label: string,
): Promise<{
  activeShlink?: EmbeddedLink;
  boundShlRequest: BoundShlRequest | null;
  staticShlInfo: LinkedRecordInfo | null;
}> {
  if (effectiveLinkMode === "off") {
    return { activeShlink: undefined, boundShlRequest: null, staticShlInfo: null };
  }
  if (state.bindLocalShl) {
    const derived = await deriveLocalShl(contentSeedBytes, target, effectiveLinkMode, label);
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

async function buildInnerPayload(seq: number): Promise<BuiltInner> {
  const zeroStats: PrepareStats = { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 };
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const target = findShlTarget(state.shlTargetId);
  const effectiveLinkMode: LinkMode = gen?.shlinkOnly ? "link-only" : state.linkMode;
  const label = state.shlLabel.trim().slice(0, 128);

  // Universal Link-only card (zero inline health data, compact 1-byte fhir-generic codec ref)
  if (effectiveLinkMode === "link-only") {
    const { activeShlink, boundShlRequest, staticShlInfo } = await resolveActiveShlink(
      new Uint8Array(0),
      target,
      "link-only",
      label,
    );
    const shlWire = encodeShlinkBits(activeShlink!);
    const payload = new Uint8Array(1 + shlWire.length);
    payload[0] = FLAG_HAS_SHLINK;
    payload.set(shlWire, 1);
    const codecRef: CodecRef = { id: 1 };
    const innerBody = packInnerBody({ codec: codecRef, input: payload });
    return {
      codecRef,
      innerBody,
      codecRefBytes: 1,
      shlinkBytes: shlWire.length,
      origFhirBytes: 0,
      entries: 0,
      offlineSummary: "Link-only card (zero inline health data)",
      preparedJsonBytes: 0,
      prepareStats: zeroStats,
      compressionLabel: "link-only",
      wasmEncodeMs: null,
      zstdSavedVsPreserve: null,
      boundShlRequest,
      staticShlInfo,
    };
  }

  // Domain codec preset (all 14 hash-addressed WASM codecs)
  if (dom) {
    const codecRef: CodecRef = { sha256: hexToBytes(dom.wasmSha256) };
    const codecRefBytes = 33;

    // Instant zero-network fast path when no link is attached and the preset model is unmodified
    if (effectiveLinkMode === "off" && !state.jsonDirty) {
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
        compressionLabel: "domain",
        wasmEncodeMs: null,
        zstdSavedVsPreserve: null,
        boundShlRequest: null,
        staticShlInfo: null,
      };
    }

    // Live in-browser WASM shc_encode path (for embedded shlink AND/OR live model JSON edits)
    let parsedModel: unknown;
    try {
      parsedModel = JSON.parse(state.jsonText);
    } catch (e) {
      throw new Error(`Invalid JSON: ${(e as Error).message}`);
    }
    if (!parsedModel || typeof parsedModel !== "object" || Array.isArray(parsedModel)) {
      throw new Error(`Expected a JSON object for the ${dom.codecName} model.`);
    }
    const cleanModel: Record<string, unknown> = { ...(parsedModel as Record<string, unknown>) };
    delete cleanModel.shlink;
    const cleanModelJson = JSON.stringify(cleanModel);
    const contentSeedBytes = utf8.encode(cleanModelJson);

    const { activeShlink, boundShlRequest, staticShlInfo } = await resolveActiveShlink(
      contentSeedBytes,
      target,
      effectiveLinkMode,
      label,
    );

    const isCached = wasmModuleCache.has(dom.wasmSha256);
    if (!isCached) {
      state.codecBusy = `Loading ${dom.codecName}.wasm…`;
      renderDynamicRegions();
    }
    let mod: WebAssembly.Module;
    try {
      mod = await loadDomainCodecWasm(dom.codecName, dom.wasmSha256);
    } finally {
      if (seq === recomputeSeq) {
        state.codecBusy = null;
      }
    }

    const encodeInputObj = activeShlink ? { ...cleanModel, shlink: activeShlink } : cleanModel;
    const enc = callWasmCodec(mod, "shc_encode", utf8.encode(JSON.stringify(encodeInputObj)));
    if (enc.status !== 0) {
      throw new Error(
        `${dom.codecName}.wasm shc_encode refused (status ${enc.status}): ${enc.text || "invalid model input"}`,
      );
    }

    let shlinkBytes = 0;
    if (activeShlink) {
      if (!state.jsonDirty) {
        const baseLen = b64ToBytes(dom.inputB64).length;
        shlinkBytes = Math.max(0, enc.bytes.length - baseLen);
      } else {
        const baseEnc = callWasmCodec(mod, "shc_encode", contentSeedBytes);
        shlinkBytes = baseEnc.status === 0 ? Math.max(0, enc.bytes.length - baseEnc.bytes.length) : 0;
      }
    }

    let origFhirBytes = dom.fhirBytes;
    let entries = dom.entries;
    if (state.jsonDirty) {
      try {
        const dec = callWasmCodec(mod, "shc_decode", enc.bytes);
        if (dec.status === 0) {
          origFhirBytes = dec.bytes.length;
          const decoded = JSON.parse(dec.text);
          const bundleObj = decoded?.resourceType === "Bundle" ? decoded : decoded?.bundle;
          if (Array.isArray(bundleObj?.entry)) entries = bundleObj.entry.length;
        }
      } catch {
        // Keep preset baseline metrics if decode preview fails
      }
    }

    const innerBody = packInnerBody({ codec: codecRef, input: enc.bytes });
    const thinnedSteps = state.budgetResult?.appliedSteps.length ?? 0;
    const offlineSummary =
      thinnedSteps > 0
        ? `Thinned ${dom.codecName} card (${countFmt.format(entries)} FHIR entries)`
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
      compressionLabel: "domain-wasm",
      wasmEncodeMs: enc.ms,
      zstdSavedVsPreserve: null,
      boundShlRequest,
      staticShlInfo,
    };
  }

  // Baseline codec (fhir-generic) preset or Custom FHIR R4–R6 JSON
  let parsedBundle: any = null;
  let contentSeedBytes: Uint8Array = new Uint8Array(0);
  let zstdRew: Uint8Array | null = null;
  let zstdPres: Uint8Array | null = null;

  if (gen && !gen.shlinkOnly && !state.jsonDirty) {
    zstdRew = b64ToBytes(gen.zstdRewrittenB64);
    zstdPres = b64ToBytes(gen.zstdPreservedB64);
    contentSeedBytes = state.preserveIds ? zstdPres : zstdRew;
  } else {
    try {
      parsedBundle = JSON.parse(state.jsonText);
    } catch (e) {
      throw new Error(`Invalid JSON: ${(e as Error).message}`);
    }
    if (
      !parsedBundle ||
      typeof parsedBundle !== "object" ||
      parsedBundle.resourceType !== "Bundle" ||
      !Array.isArray(parsedBundle.entry)
    ) {
      throw new Error('Expected a FHIR Bundle JSON object with "resourceType": "Bundle" and an "entry" array.');
    }
    contentSeedBytes = utf8.encode(JSON.stringify(parsedBundle));
  }

  const { activeShlink, boundShlRequest, staticShlInfo } = await resolveActiveShlink(
    contentSeedBytes,
    target,
    effectiveLinkMode,
    label,
  );

  // Pre-compressed Zstd-19 + 112 KiB FHIR dict fast path for unmodified fhir-generic presets
  if (gen && !gen.shlinkOnly && !state.jsonDirty && zstdRew && zstdPres) {
    const bundleWire = state.preserveIds ? zstdPres : zstdRew;
    const shlWire = activeShlink ? encodeShlinkBits(activeShlink) : new Uint8Array(0);
    const flags = FLAG_HAS_BUNDLE | (activeShlink ? FLAG_HAS_SHLINK : 0);
    const payload = new Uint8Array(1 + shlWire.length + bundleWire.length);
    payload[0] = flags;
    payload.set(shlWire, 1);
    payload.set(bundleWire, 1 + shlWire.length);
    const codecRef: CodecRef = { id: 1 };
    const innerBody = packInnerBody({ codec: codecRef, input: payload });
    const stats = state.preserveIds ? zeroStats : gen.rewrittenStats;
    const preparedJsonBytes = state.preserveIds ? gen.origJsonBytes : gen.preparedJsonBytes;
    return {
      codecRef,
      innerBody,
      codecRefBytes: 1,
      shlinkBytes: shlWire.length,
      origFhirBytes: gen.origJsonBytes,
      entries: gen.entries,
      offlineSummary: gen.offlineSummary,
      preparedJsonBytes,
      prepareStats: stats,
      compressionLabel: "zstd",
      wasmEncodeMs: null,
      zstdSavedVsPreserve: zstdPres.length - zstdRew.length,
      boundShlRequest,
      staticShlInfo,
    };
  }

  // Live in-browser WASM shc_encode for edited preset JSON or Custom FHIR R4–R6 JSON (Zstd-19 + embedded 112 KiB FHIR dict)
  const origFhirBytes = contentSeedBytes.length;
  const entries = Array.isArray(parsedBundle?.entry) ? parsedBundle.entry.length : 0;
  const prepared = prepareBundle(parsedBundle, { preserveIds: state.preserveIds });
  const preparedJsonBytes = utf8.encode(JSON.stringify(prepared.bundle)).length;

  const isCached = wasmModuleCache.has(FHIR_GENERIC_WASM_SHA256);
  if (!isCached) {
    state.codecBusy = "Loading fhir-generic.wasm…";
    renderDynamicRegions();
  }
  let mod: WebAssembly.Module;
  try {
    mod = await loadDomainCodecWasm("fhir-generic", FHIR_GENERIC_WASM_SHA256);
  } finally {
    if (seq === recomputeSeq) {
      state.codecBusy = null;
    }
  }

  const encodeInputObj = activeShlink ? { bundle: prepared.bundle, shlink: activeShlink } : prepared.bundle;
  const enc = callWasmCodec(mod, "shc_encode", utf8.encode(JSON.stringify(encodeInputObj)));
  if (enc.status !== 0) {
    throw new Error(
      `fhir-generic.wasm shc_encode refused (status ${enc.status}): ${enc.text || "invalid FHIR Bundle"}`,
    );
  }

  const shlinkBytes = activeShlink ? encodeShlinkBits(activeShlink).length : 0;
  const codecRef: CodecRef = { id: 1 };
  const innerBody = packInnerBody({ codec: codecRef, input: enc.bytes });
  return {
    codecRef,
    innerBody,
    codecRefBytes: 1,
    shlinkBytes,
    origFhirBytes,
    entries,
    offlineSummary: gen
      ? `Edited ${gen.offlineSummary} (${countFmt.format(entries)} entries)`
      : `Custom FHIR Bundle (${countFmt.format(entries)} ${entries === 1 ? "entry" : "entries"})`,
    preparedJsonBytes,
    prepareStats: prepared.stats,
    compressionLabel: "zstd-wasm",
    wasmEncodeMs: enc.ms,
    zstdSavedVsPreserve: null,
    boundShlRequest,
    staticShlInfo,
  };
}

async function recompute(): Promise<void> {
  const seq = ++recomputeSeq;
  state.jsonError = null;
  state.signingError = null;
  state.clearMessage = null;

  let built: BuiltInner;
  try {
    built = await buildInnerPayload(seq);
  } catch (e) {
    if (seq !== recomputeSeq) return;
    state.codecBusy = null;
    state.jsonError = (e as Error).message;
    renderDynamicRegions();
    return;
  }
  if (seq !== recomputeSeq) return;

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
    state.signingBusy = true;
    renderPreviewOnly();
    try {
      const assets = needsMlDsaSigner ? await loadSignerAssets() : null;
      if (seq !== recomputeSeq) return;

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
        if (seq !== recomputeSeq) return;

        const jwe = await encryptShlJwe(signedRemoteShc2, boundShlRequest.shlKey, "application/shc2");
        if (seq !== recomputeSeq) return;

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
        if (seq !== recomputeSeq) return;

        const bucketJson = JSON.stringify({ jws }, null, 2) + "\n";
        const publishedLocal = saveDemoBucket(prefix, jws, bucketJson);
        bucket = { prefix, hashHex, payload: bucketPayload, bucketJson, publishedLocal };
        cardBytes = packAuthHashCheck({ iss: DEMO_ISSUER, salt: state.hashListSalt, inner: innerBody });
      } else if (state.authType === "signed-es384") {
        // Signed QR card (inline ECDSA P-384 / SHA-384, classical transitional)
        const es384 = await loadEs384Signer();
        if (seq !== recomputeSeq) return;
        const t0 = performance.now();
        cardBytes = await signCardInline({
          card: innerBody,
          privateKey: es384.privateKey,
          algId: AUTH_ALG.ES384,
          keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: es384.kidPrefix },
        });
        totalSignMs += Math.max(1, Math.round(performance.now() - t0));
        if (seq !== recomputeSeq) return;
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
        if (seq !== recomputeSeq) return;
      }

      signMs = totalSignMs;
    } catch (e) {
      if (seq !== recomputeSeq) return;
      state.signingBusy = false;
      state.signingError = (e as Error).message;
      renderDynamicRegions();
      return;
    }
    state.signingBusy = false;
  }

  const authBytes = cardBytes.length - innerBody.length - checkBytes;
  const qrPrefix = siteRoot() + "#" + SCHEME;
  const qrL = qrVersionForCardBytes(cardBytes.length, qrPrefix, "L");
  const qrM = qrVersionForCardBytes(cardBytes.length, qrPrefix, "M");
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
  const linkText = toLinkText(cardBytes, viewRoot() + "#");
  const viewerHref = toLinkText(cardBytes, "../view/#");

  state.output = {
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
    compressionLabel: built.compressionLabel,
    wasmEncodeMs: built.wasmEncodeMs,
    zstdSavedVsPreserve: built.zstdSavedVsPreserve,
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

  renderDynamicRegions();
}

/* ---------- Shell & Dynamic Rendering ---------- */

const app = document.getElementById("app")!;

function presetOptionsHtml(): string {
  const genericOpts = GENERIC_PRESETS.map(
    (p) =>
      `<option value="${esc(p.id)}"${state.presetId === p.id ? " selected" : ""}>${esc(p.name)} — ${esc(p.title)}</option>`,
  ).join("");
  const customOpt = `<option value="${CUSTOM_ID}"${state.presetId === CUSTOM_ID ? " selected" : ""}>Custom FHIR R4–R6 JSON (paste any Bundle)</option>`;

  const hashAddressedOpts = DOMAIN_PRESETS.map(
    (d) =>
      `<option value="${esc(d.id)}"${state.presetId === d.id ? " selected" : ""}>${esc(d.codecName)}/${esc(d.sampleName)} — ${esc(d.title)}</option>`,
  ).join("");

  return (
    `<optgroup label="Baseline codec (fhir-generic — R4–R6)">${genericOpts}${customOpt}</optgroup>` +
    `<optgroup label="Hash-addressed codecs">${hashAddressedOpts}</optgroup>`
  );
}

function shlTargetOptionsHtml(): string {
  return SHL_TARGETS.map(
    (t) =>
      `<option value="${esc(t.id)}"${state.shlTargetId === t.id ? " selected" : ""}>${esc(t.title)} (${countFmt.format(t.targetEntries)} entries · ${fmtBytes(t.targetFhirBytes)} FHIR)</option>`,
  ).join("");
}

function mountShell(): void {
  const { hashListBytes, signedEs384Bytes, signedBytes } = computeWrapperOverheads();
  const hashTagHex = fmtHexByte(ENVELOPE_HASH_LISTED);
  const signedTagHex = fmtHexByte(ENVELOPE_SIGNED);
  const bindTagHex = fmtHexByte(BIND_TO_CARD);

  app.innerHTML = `<div class="pagehead">
  <h1 tabindex="-1">Card Composer</h1>
  <p class="lede">Zero-server interactive SMART Health Cards Lab composer. Pick any of the 15 codecs (<code>fhir-generic</code> or all ${DOMAIN_CODEC_COUNT} hash-addressed domain codecs)—or paste your own FHIR R4–R6 Bundle—edit JSON live in your browser, fit over-budget cards to a target QR version with <code>fitToBudget</code>, attach an embedded SMART Health Link to a card-bound full record, and sign with FIPS 204 <code>ML-DSA-65</code> or transitional <code>ES384</code>.</p>
</div>

<div class="compose-grid">
  <div class="compose-controls">
    <!-- Card 1: Payload & Codec -->
    <section class="control-card" aria-labelledby="step1-h">
      <div class="control-card-head">
        <h2 id="step1-h"><span class="step-num">1</span>Payload &amp; Codec</h2>
        <span id="compression-tag"></span>
      </div>
      <div id="handoff-banner" class="handoff-banner" hidden></div>
      <label class="field-label" for="preset-select">Preset or custom FHIR Bundle</label>
      <select id="preset-select">${presetOptionsHtml()}</select>
      <p class="preset-desc" id="preset-desc"></p>
      <p class="preset-help-note">Includes the registered baseline <code>fhir-generic</code> codec and all ${DOMAIN_CODEC_COUNT} hash-addressed domain codecs (15 codecs total, including <code>cycle-log</code>) — all supporting live in-browser encoding and embedded links.</p>

      <div id="from-bundle-suggest" class="from-bundle-suggest" hidden></div>
      <div id="from-bundle-receipt" class="from-bundle-receipt" hidden></div>

      <div id="generic-only-controls">
        <label class="check-row" id="rewrite-toggle-wrap">
          <input type="checkbox" id="rewrite-toggle" checked>
          <span class="check-row-text">
            <strong>Rewrite internal URLs &amp; IDs to <code>resource:#</code> (default ON)</strong>
            <small>Unchecking sets <code>preserveIds: true</code> to keep original <code>fullUrl</code>, <code>resource.id</code>, and references.</small>
          </span>
        </label>
        <div class="metrics-pills" id="prepare-metrics"></div>
      </div>

      <div id="editor-controls">
        <div class="codec-busy-note" id="codec-busy-note" role="status" hidden></div>
        <div class="mode-strip" id="reset-preset-wrap" hidden>
          <span class="note" id="reset-preset-note">Edited locally — encoding live in browser via <code>fhir-generic.wasm</code> (<code>shc_encode</code>).</span>
          <button type="button" class="small" id="reset-preset-btn">Reset to preset</button>
        </div>
        <details class="json-details" id="json-details">
          <summary id="json-summary">Inspect or edit FHIR Bundle JSON</summary>
          <div>
            <textarea id="json-editor" class="json-editor" spellcheck="false" aria-label="FHIR Bundle JSON"></textarea>
            <div id="json-error" class="inline-error" role="alert" hidden></div>
          </div>
        </details>
      </div>
    </section>

    <!-- Card 1b: QR Budget (fitToBudget) -->
    <section class="control-card budget-panel" id="budget-panel" aria-labelledby="budget-h"></section>

    <!-- Card 2: Embedded Link -->
    <section class="control-card" aria-labelledby="step2-h">
      <div class="control-card-head">
        <h2 id="step2-h"><span class="step-num">2</span>Embedded Link</h2>
        <span class="tag" id="shl-mode-tag">SMART Health Link</span>
      </div>
      <div id="shl-generic-wrap">
        <div class="seg-group" role="radiogroup" aria-label="Embedded link mode">
          <button type="button" class="seg-btn" data-link-mode="off">No link</button>
          <button type="button" class="seg-btn" data-link-mode="summary-with-link">Summary with link</button>
          <button type="button" class="seg-btn" data-link-mode="link-only">Link-only card</button>
        </div>
        <div class="shl-fields" id="shl-fields" hidden>
          <div>
            <label class="field-label" for="shl-target-select">Linked record target (<code>application/shc2</code>)</label>
            <select id="shl-target-select">${shlTargetOptionsHtml()}</select>
          </div>
          <div>
            <label class="field-label" for="shl-label-input">Link label (plain-English clinical title, max 128 bytes)</label>
            <input type="text" id="shl-label-input" maxlength="128" placeholder="Full Historical Health Summary">
          </div>
          <div class="shl-compare" id="shl-compare" hidden></div>
          <label class="check-row shl-bind-row" id="bind-local-shl-wrap">
            <input type="checkbox" id="bind-local-shl-toggle" checked>
            <span class="check-row-text">
              <strong>Sign &amp; bind linked record to this card in browser (demo key)</strong>
              <small>Signs the linked <code>application/shc2</code> card with <code>bind_kind=${bindTagHex}</code> (<code>binds_sha256</code>) over this card's exact body, encrypts it with <code>AES-256-GCM</code>, and saves it locally so the Viewer verifies binding.</small>
            </span>
          </label>
          <div class="shl-status-row" id="shl-status-row"></div>
          <p class="shl-wire-note" id="shl-wire-note"></p>
        </div>
        <p class="note" id="shl-off-note" style="margin:0;">Works across all 15 codecs: attach an encrypted <code>AES-256-GCM</code> embedded link (carrying a signed <code>application/shc2</code> full record) alongside any offline card via live WASM <code>shc_encode</code> (<strong>Summary with link</strong>), or emit a compact link-only card with zero inline health data (<strong>Link-only card</strong>).</p>
      </div>
    </section>

    <!-- Card 3: Authentication Wrapper -->
    <section class="control-card" aria-labelledby="step3-h">
      <div class="control-card-head">
        <h2 id="step3-h"><span class="step-num">3</span>Authentication Wrapper</h2>
        <span class="tag">Live Browser ML-DSA-65 &amp; ES384</span>
      </div>

      <div class="auth-radios" role="radiogroup" aria-label="Card authentication type">
        <label class="auth-card" data-auth-card="unsigned">
          <input type="radio" name="auth-type" value="unsigned" checked>
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Unsigned card</span>
              <span class="auth-card-cost">+0 B wrapper · 2 B check</span>
            </span>
            <p class="auth-card-desc">No issuer assertion. Carries the standard 2-byte SHA-256 truncation check.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="hash-listed">
          <input type="radio" name="auth-type" value="hash-listed">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Hash-listed card</span>
              <span class="auth-card-cost">+${countFmt.format(hashListBytes)} B wrapper</span>
            </span>
            <p class="auth-card-desc">Authentication wrapper <code>0x80 0x00 ${hashTagHex}</code>: salted card hash published in a signed <code>.well-known/shc2-hashes/&lt;4-hex&gt;.json</code> list — fits in QR with instant revocation.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="signed-es384">
          <input type="radio" name="auth-type" value="signed-es384">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Signed QR card (ES384 · transitional)</span>
              <span class="auth-card-cost">+${countFmt.format(signedEs384Bytes)} B wrapper · fits in QR</span>
            </span>
            <p class="auth-card-desc">Authentication wrapper <code>0x80 0x00 ${signedTagHex}</code> (<code>alg_id 4</code>): 96-byte ECDSA P-384 signature inside the QR card. Verifies offline today; classical transitional (not quantum-resistant).</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="signed">
          <input type="radio" name="auth-type" value="signed">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">Signed card (ML-DSA-65 link text)</span>
              <span class="auth-card-cost">+${countFmt.format(signedBytes)} B wrapper</span>
            </span>
            <p class="auth-card-desc">Authentication wrapper <code>0x80 0x00 ${signedTagHex}</code> (<code>alg_id 1</code>): air-gapped 3,309-byte FIPS 204 <code>ML-DSA-65</code> post-quantum signature inside the card. Exceeds Version 40 QR — uses <code>shc2:/b/</code> link text and verifies offline before codec decode.</p>
          </span>
        </label>
      </div>

      <div id="signing-error" class="inline-error" role="alert" hidden></div>

      <div class="hash-list-box" id="hash-list-box" hidden>
        <label class="check-row revoke-row" id="revoke-row">
          <input type="checkbox" id="revoke-toggle">
          <span class="check-row-text">
            <strong>Revoke this card on the hash list</strong>
            <small>Moves the salted hash from <code>hashes[]</code> → <code>revoked[]</code> and re-signs the list <strong>without changing a single byte of the QR code</strong>.</small>
          </span>
        </label>
        <div class="bucket-actions" id="bucket-actions"></div>
        <details id="bucket-details">
          <summary id="bucket-summary">Inspect signed static CDN list file</summary>
          <div id="bucket-content"></div>
        </details>
      </div>

      <div class="pq-budget" id="pq-budget"></div>

      <div class="demo-storage-bar" id="demo-storage-bar"></div>
    </section>
  </div>

  <!-- Right Column (Sticky): Live Card & QR Output -->
  <aside class="compose-output" aria-label="Live composed card preview">
    <div class="preview-card" id="preview-panel"></div>
  </aside>
</div>`;

  // Initialize input values
  (document.getElementById("json-editor") as HTMLTextAreaElement).value = state.jsonText;
  (document.getElementById("shl-target-select") as HTMLSelectElement).value = state.shlTargetId;
  (document.getElementById("shl-label-input") as HTMLInputElement).value = state.shlLabel;
  (document.getElementById("bind-local-shl-toggle") as HTMLInputElement).checked = state.bindLocalShl;
  if (state.openJsonOnMount) {
    (document.getElementById("json-details") as HTMLDetailsElement).open = true;
  }
  bindEvents();
}

function renderDemoStorageBar(): void {
  const bar = document.getElementById("demo-storage-bar");
  if (!bar) return;
  const counts = countDemoStorage();
  const detail =
    counts.total === 0
      ? "No local demo data stored in this browser (2 h TTL · max 8 per kind)."
      : `Local browser demo data: ${counts.total} ${counts.total === 1 ? "entry" : "entries"} (${counts.buckets} hash ${counts.buckets === 1 ? "list" : "lists"}, ${counts.shls} linked ${counts.shls === 1 ? "record" : "records"} · 2 h TTL).`;
  const feedback = state.clearMessage ? ` ${state.clearMessage}` : "";
  bar.innerHTML =
    `<span class="demo-storage-meta">${esc(detail + feedback)}</span>` +
    `<button type="button" class="small" id="clear-demo-storage-btn"${counts.total === 0 ? " disabled" : ""}>Clear local demo data (${counts.total})</button>`;
}

function fmtQrVer(v: number | null): string {
  return v !== null ? `V${v}-L` : ">V40";
}

function renderBudgetPanel(): void {
  const panel = document.getElementById("budget-panel");
  if (!panel) return;

  const gen = findGenericPreset(state.presetId);
  const out = state.output;
  const effectiveLinkMode: LinkMode = gen?.shlinkOnly ? "link-only" : state.linkMode;
  const codecName = activeCodecName();
  const steps = getBudgetStepsForCodec(codecName);

  if (effectiveLinkMode === "link-only") {
    panel.classList.add("is-compact");
    panel.innerHTML =
      `<div class="budget-note-only">` +
        `<h2 id="budget-h" class="budget-inline-h"><span class="step-num">1b</span>QR Budget (<code>fitToBudget</code>)</h2>` +
        `<p class="budget-note-text">Link-only cards carry zero inline health data — no QR budget thinning needed.</p>` +
      `</div>`;
    return;
  }

  if (!steps || steps.length === 0) {
    panel.classList.add("is-compact");
    const qrBit = out?.qrL != null ? ` (currently ${countFmt.format(out.cardBytes.length)} B · V${out.qrL}-L)` : "";
    panel.innerHTML =
      `<div class="budget-note-only">` +
        `<h2 id="budget-h" class="budget-inline-h"><span class="step-num">1b</span>QR Budget (<code>fitToBudget</code>)</h2>` +
        `<p class="budget-note-text"><code>${esc(codecName)}</code> already fits in a compact QR${esc(qrBit)} and defines no lossy thinning steps.</p>` +
      `</div>`;
    return;
  }

  panel.classList.remove("is-compact");
  const analysis = state.budgetResult;

  // Header status tag (reconciled with actual encoded QR version when a link is attached)
  const hasRealShlink = effectiveLinkMode === "summary-with-link" && Boolean(out && out.shlinkBytes > 0);
  const displayActiveQr = hasRealShlink && out ? out.qrL : analysis?.active.qrVersion ?? null;
  let tagHtml = `<span class="tag">${steps.length} ${steps.length === 1 ? "step" : "steps"}</span>`;
  if (state.budgetBusy) {
    tagHtml = `<span class="tag tag-raw">Evaluating…</span>`;
  } else if (analysis) {
    if (analysis.appliedSteps.length > 0 && analysis.active.fits) {
      tagHtml = `<span class="tag tag-zstd">Thinned → ${esc(fmtQrVer(displayActiveQr))}</span>`;
    } else if (analysis.appliedSteps.length > 0 && !analysis.active.fits) {
      tagHtml = `<span class="tag tag-raw">Best ${esc(fmtQrVer(displayActiveQr))}</span>`;
    } else if (analysis.targetQrVersion !== null && analysis.active.fits) {
      tagHtml = `<span class="tag tag-zstd">Fits V${analysis.targetQrVersion}-L</span>`;
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      tagHtml = `<span class="tag tag-raw">Exceeds V${analysis.targetQrVersion}-L</span>`;
    }
  } else if (out?.qrL != null && out.qrL > 25) {
    tagHtml = `<span class="tag tag-raw">Full ${esc(fmtQrVer(out.qrL))}</span>`;
  }

  // Target QR Version segmented picker
  const targetsHtml = BUDGET_TARGETS.map((opt) => {
    const isActive =
      opt.value === "off"
        ? state.budgetTarget === "off" && state.budgetMode === "auto"
        : state.budgetTarget === opt.value;
    return (
      `<button type="button" class="seg-btn budget-target-btn${isActive ? " is-active" : ""}" ` +
        `data-budget-target="${String(opt.value)}" aria-checked="${isActive ? "true" : "false"}">` +
        `<span class="budget-target-main">${esc(opt.label)}</span>` +
        `<span class="budget-target-sub">${esc(opt.sublabel)}</span>` +
      `</button>`
    );
  }).join("");

  // Summary box
  let summaryClass = "budget-summary";
  let summaryHtml = "";
  const shlinkReserveNote =
    analysis && analysis.reserveShlinkBytes > 0 && !hasRealShlink
      ? ` · +${countFmt.format(analysis.reserveShlinkBytes)} B reserved for shlink`
      : "";

  if (state.budgetBusy) {
    summaryClass += " is-busy";
    summaryHtml = `<p class="budget-summary-line">Running <code>fitToBudget</code> for <code>${esc(codecName)}</code>…</p>`;
  } else if (analysis) {
    const origLabel = hasRealShlink
      ? `${countFmt.format(analysis.original.cardBytes)} B`
      : `${countFmt.format(analysis.original.cardBytes)} B (${fmtQrVer(analysis.original.qrVersion)})`;
    const activeLabel =
      hasRealShlink && out
        ? `${countFmt.format(analysis.active.cardBytes)} B + ${countFmt.format(out.shlinkBytes)} B link = ${countFmt.format(out.cardBytes.length)} B (${fmtQrVer(out.qrL)})`
        : `${countFmt.format(analysis.active.cardBytes)} B (${fmtQrVer(analysis.active.qrVersion)})`;
    const stepCountLabel = `${analysis.appliedSteps.length} ${analysis.appliedSteps.length === 1 ? "step" : "steps"} applied`;
    const modeNote = analysis.mode === "manual" ? " · manual override" : "";

    const lossPillsHtml = analysis.appliedLossBadges
      .map((b) => `<span class="loss-badge ${b.cssClass}">${esc(b.label)}</span>`)
      .join("");
    const resetBtnHtml =
      analysis.appliedSteps.length > 0 || state.budgetTarget !== "off" || state.budgetMode === "manual"
        ? `<button type="button" class="small" id="budget-reset-btn">Reset to full record</button>`
        : "";
    const footerHtml =
      lossPillsHtml || resetBtnHtml
        ? `<div class="budget-summary-foot"><div class="budget-loss-pills">${lossPillsHtml}</div>${resetBtnHtml}</div>`
        : "";

    if (analysis.appliedSteps.length === 0 && analysis.targetQrVersion !== null && analysis.active.fits) {
      summaryClass += " is-fits";
      summaryHtml =
        `<p class="budget-summary-line">Already fits <strong>V${analysis.targetQrVersion}-L</strong> (${esc(activeLabel)}${esc(shlinkReserveNote)}) — no thinning needed.</p>` +
        footerHtml;
    } else if (analysis.appliedSteps.length > 0 && (analysis.targetQrVersion === null || analysis.active.fits)) {
      summaryClass += " is-thinned";
      const savedBit =
        analysis.savedBytes > 0
          ? ` · Saved <strong>${countFmt.format(analysis.savedBytes)} B</strong>`
          : "";
      summaryHtml =
        `<p class="budget-summary-line">Thinned <strong>${esc(origLabel)}</strong> → <strong>${esc(activeLabel)}</strong>${savedBit} (${esc(stepCountLabel + modeNote + shlinkReserveNote)})</p>` +
        footerHtml;
    } else if (analysis.targetQrVersion !== null && !analysis.active.fits) {
      summaryClass += " is-exceeds";
      const headline =
        analysis.appliedSteps.length > 0
          ? `Best achieved <strong>${esc(activeLabel)}</strong> after ${esc(stepCountLabel)} (down from ${esc(origLabel)}${esc(shlinkReserveNote)}) — still exceeds <strong>V${analysis.targetQrVersion}-L</strong>.`
          : `Still exceeds <strong>V${analysis.targetQrVersion}-L</strong> (${esc(origLabel)}${esc(shlinkReserveNote)}) — no thinning step reduced this record further.`;
      summaryHtml =
        `<p class="budget-summary-line">${headline}</p>` +
        footerHtml +
        `<div class="budget-exceeds-advice">` +
          `<span>Recommend pairing with an <strong>Embedded SMART Health Link</strong> (<em>Summary with link</em> or <em>Link-only card</em>) or selecting a larger QR target.</span>` +
          `<button type="button" class="small" id="budget-link-only-btn">Use Link-only card</button>` +
        `</div>`;
    } else {
      summaryHtml =
        `<p class="budget-summary-line">Full record: <strong>${esc(origLabel)}</strong> — toggle any step below or pick a QR target above.</p>` +
        footerHtml;
    }
  } else if (out) {
    const curLabel = `${countFmt.format(out.cardBytes.length)} B · ${fmtQrVer(out.qrL)}`;
    if (out.qrL === null || out.qrL > 25) {
      summaryClass += " is-hint";
      summaryHtml = `<p class="budget-summary-line">Full record: <strong>${esc(curLabel)}</strong> (exceeds V25-L screen-scan target) — click <strong>V25-L</strong> above to run <code>fitToBudget</code> live, or toggle individual steps below.</p>`;
    } else {
      summaryHtml = `<p class="budget-summary-line">Full record: <strong>${esc(curLabel)}</strong> — pick a QR target above or toggle individual thinning steps below to test live.</p>`;
    }
  } else {
    summaryHtml = `<p class="budget-summary-line">Pick a QR target above or toggle individual thinning steps below to evaluate <code>fitToBudget</code> live.</p>`;
  }

  // Automatic shlink recommendation CTA when clinical data was subsetted and linkMode === "off"
  const shlinkCtaHtml =
    analysis?.shlinkRecommended && effectiveLinkMode === "off"
      ? `<div class="budget-shlink-cta" role="region" aria-label="Recommended SMART Health Link">` +
          `<p class="budget-shlink-cta-text">Clinical data was subsetted to fit this QR target. Attach the full record via an embedded SMART Health Link so receivers can fetch the complete data in 1 tap.</p>` +
          `<button type="button" class="small primary" id="budget-attach-shlink-btn">Attach full record via SMART Health Link →</button>` +
        `</div>`
      : "";

  // Step-by-step interactive rows
  const stepRowsHtml = steps
    .map((step, idx) => {
      const row = analysis?.rows[idx];
      const badge = row ? row.badge : classifyStepLossBadge(step);
      const checked = row ? row.applied : state.budgetMode === "manual" && state.budgetManualStepIds.includes(step.id);
      const disabled = row ? !row.changed : false;
      const receiptText = row ? (row.changed ? row.receipt : "") : step.description;

      let metricHtml = `<span class="budget-step-metric is-idle">Click to test</span>`;
      if (row) {
        if (row.changed) {
          const savedStr = row.savedBytes > 0 ? ` (−${countFmt.format(row.savedBytes)} B)` : "";
          metricHtml = `<span class="budget-step-metric${row.savedBytes > 0 ? " is-saved" : ""}">${countFmt.format(row.cardBytes)} B · ${esc(fmtQrVer(row.qrVersion))}${esc(savedStr)}</span>`;
        } else {
          metricHtml = `<span class="budget-step-metric is-noop">No change</span>`;
        }
      }

      return (
        `<label class="budget-step-row${checked ? " is-applied" : ""}${disabled ? " is-noop" : ""}">` +
          `<input type="checkbox" data-budget-step="${esc(step.id)}"${checked ? " checked" : ""}${disabled ? " disabled" : ""}>` +
          `<span class="budget-step-body">` +
            `<span class="budget-step-top">` +
              `<span class="budget-step-title">${esc(step.label)}</span>` +
              `<span class="loss-badge ${badge.cssClass}">${esc(badge.label)}</span>` +
              metricHtml +
            `</span>` +
            (receiptText ? `<span class="budget-step-receipt">${esc(receiptText)}</span>` : "") +
          `</span>` +
        `</label>`
      );
    })
    .join("");

  const appliedBadgeText =
    analysis && analysis.appliedSteps.length > 0 ? ` · ${analysis.appliedSteps.length} applied` : "";

  panel.innerHTML =
    `<div class="control-card-head">` +
      `<h2 id="budget-h"><span class="step-num">1b</span>QR Budget (<code>fitToBudget</code>)</h2>` +
      tagHtml +
    `</div>` +
    `<div class="budget-targets" role="radiogroup" aria-label="Target QR version">${targetsHtml}</div>` +
    (state.budgetError ? `<div class="inline-error" role="alert">${esc(state.budgetError)}</div>` : "") +
    `<div class="${summaryClass}">${summaryHtml}</div>` +
    shlinkCtaHtml +
    `<details class="budget-steps-details" id="budget-steps-details"${state.budgetStepsOpen ? " open" : ""}>` +
      `<summary>Thinning steps for <code>${esc(codecName)}</code> (${steps.length} ${steps.length === 1 ? "step" : "steps"}${esc(appliedBadgeText)})</summary>` +
      `<div class="budget-steps">${stepRowsHtml}</div>` +
    `</details>`;
}

function renderDynamicRegions(): void {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const out = state.output;
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  const effectiveLinkMode: LinkMode = isShlOnlyPreset ? "link-only" : state.linkMode;

  // 1. Payload & Codec card dynamic elements
  const handoffBanner = document.getElementById("handoff-banner")!;
  if (state.handoffBanner) {
    handoffBanner.innerHTML =
      `<span>${esc(state.handoffBanner)}</span>` +
      `<button type="button" class="small handoff-dismiss" id="dismiss-handoff-btn" aria-label="Dismiss handoff notice">×</button>`;
    handoffBanner.hidden = false;
  } else {
    handoffBanner.hidden = true;
  }

  const compTag = document.getElementById("compression-tag")!;
  if (effectiveLinkMode === "link-only") {
    compTag.innerHTML = `<span class="tag tag-zstd">fhir-generic · Link-only card</span>`;
  } else if (dom) {
    const liveBit =
      out?.compressionLabel === "domain-wasm"
        ? ` · Live WASM${out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : ""}`
        : "";
    compTag.innerHTML = `<span class="tag tag-domain">${esc(dom.codecLabel + liveBit)}</span>`;
  } else if (gen && !state.jsonDirty) {
    compTag.innerHTML = `<span class="tag tag-zstd">fhir-generic · Zstd-19 + 112K Dict</span>`;
  } else {
    const msBit =
      out?.compressionLabel === "zstd-wasm" && out.wasmEncodeMs != null ? ` (${out.wasmEncodeMs} ms)` : "";
    compTag.innerHTML = `<span class="tag tag-zstd">fhir-generic · Live WASM Zstd-19 + 112K Dict${esc(msBit)}</span>`;
  }

  const descEl = document.getElementById("preset-desc")!;
  if (dom) {
    const liveNote =
      state.jsonDirty || effectiveLinkMode === "summary-with-link"
        ? `Live in-browser ${dom.codecName}.wasm shc_encode (${fmtBytes(out?.origFhirBytes ?? dom.fhirBytes)} FHIR Bundle).`
        : `${dom.subtitle} (${fmtBytes(dom.fhirBytes)} FHIR Bundle · ${countFmt.format(dom.entries)} entries).`;
    descEl.textContent = liveNote;
  } else if (gen) {
    descEl.textContent = gen.subtitle;
  } else {
    descEl.textContent =
      "Paste or edit any FHIR R4, R4B, R5, or R6 Bundle JSON below. Deep resource:# rewriting and live Zstd-19 + 112 KiB FHIR dictionary encoding run locally via fhir-generic.wasm (shc_encode).";
  }

  const genericOnlyControls = document.getElementById("generic-only-controls")!;
  genericOnlyControls.hidden = Boolean(dom) || isShlOnlyPreset;

  const editorControls = document.getElementById("editor-controls")!;
  editorControls.hidden = isShlOnlyPreset;

  const codecBusyNote = document.getElementById("codec-busy-note")!;
  if (state.codecBusy) {
    codecBusyNote.textContent = state.codecBusy;
    codecBusyNote.hidden = false;
  } else {
    codecBusyNote.hidden = true;
  }

  const rewriteToggle = document.getElementById("rewrite-toggle") as HTMLInputElement;
  rewriteToggle.checked = !state.preserveIds;

  const resetWrap = document.getElementById("reset-preset-wrap")!;
  const resetNote = document.getElementById("reset-preset-note")!;
  const resetBtn = document.getElementById("reset-preset-btn") as HTMLButtonElement;
  const thinnedCount = state.budgetResult?.appliedSteps.length ?? 0;
  const presetBaseJson = dom ? prettyDomainModel(dom) : gen ? gen.rawJson : "";
  const isPureBudgetThin = thinnedCount > 0 && state.originalJsonText === presetBaseJson;
  const canReset = Boolean(((gen && !gen.shlinkOnly) || dom) && state.jsonDirty && !isPureBudgetThin && !state.projectionResult);
  resetWrap.hidden = !canReset;

  // IG-aware fromBundle projection suggestion (on Custom FHIR JSON or fhir-generic Bundles) & receipt (after projection)
  const suggestEl = document.getElementById("from-bundle-suggest")!;
  const receiptEl = document.getElementById("from-bundle-receipt")!;
  if (!dom && !isShlOnlyPreset && !state.jsonError) {
    const match = detectFromBundleMatch(state.originalJsonText || state.jsonText);
    if (match) {
      suggestEl.innerHTML =
        `<div class="from-bundle-suggest-copy">` +
          `<p class="from-bundle-suggest-title">Detected <strong>${esc(match.processor.igLabel)}</strong> — project to <code>${esc(match.processor.codecName)}</code>?</p>` +
          `<p class="from-bundle-suggest-desc">Runs <code>codecs/${esc(match.processor.codecName)}/from-bundle.ts</code> locally to build a compact domain model and explicitly report any unmapped clinical items.</p>` +
        `</div>` +
        `<button type="button" class="small primary" id="run-from-bundle-btn" data-project-codec="${esc(match.processor.codecName)}">Project to ${esc(match.processor.codecName)} →</button>`;
      suggestEl.hidden = false;
    } else {
      suggestEl.hidden = true;
    }
  } else {
    suggestEl.hidden = true;
  }

  if (state.projectionResult && dom && dom.codecName === state.projectionResult.codecName) {
    const pr = state.projectionResult;
    const unmappedCount = pr.clinicalUnmapped.length;
    const ignoredCount = pr.structuralIgnored.length;
    const statusPill =
      unmappedCount === 0
        ? `<span class="tag tag-zstd">✓ 0 clinical items unmapped</span>`
        : `<span class="tag tag-raw">! ${countFmt.format(unmappedCount)} clinical ${unmappedCount === 1 ? "item" : "items"} unmapped</span>`;
    const unmappedHtml =
      unmappedCount > 0
        ? `<ul class="from-bundle-unmapped-list">${pr.clinicalUnmapped
            .slice(0, 12)
            .map(
              (u) =>
                `<li><code>${esc(u.resourceType)}${u.path ? `.${esc(u.path)}` : ""}</code> — ${esc(u.reason)}${u.summary ? ` <span class="note">(${esc(u.summary)})</span>` : ""}</li>`,
            )
            .join("")}${unmappedCount > 12 ? `<li class="note">…and ${countFmt.format(unmappedCount - 12)} more unmapped items.</li>` : ""}</ul>`
        : "";
    const ignoredHtml =
      ignoredCount > 0
        ? `<details class="from-bundle-ignored"><summary>${countFmt.format(ignoredCount)} structural FHIR ${ignoredCount === 1 ? "item" : "items"} ignored (generated narratives, server meta, re-derived summaries)</summary><ul>${pr.structuralIgnored
            .slice(0, 15)
            .map((ig) => `<li><code>${esc(ig.resourceType)}${ig.path ? `.${esc(ig.path)}` : ""}</code> — ${esc(ig.reason)}</li>`)
            .join("")}${ignoredCount > 15 ? `<li class="note">…and ${countFmt.format(ignoredCount - 15)} more structural items.</li>` : ""}</ul></details>`
        : "";
    const backBtn = state.projectedFromFhirJson
      ? `<button type="button" class="small" id="back-to-fhir-btn">Back to Custom FHIR JSON</button>`
      : "";
    receiptEl.innerHTML =
      `<div class="from-bundle-receipt-head">` +
        `<div><strong>Projected via <code>${esc(pr.codecName)}/from-bundle.ts</code></strong> <span class="note">(${countFmt.format(pr.mappedEntries)}/${countFmt.format(pr.sourceEntries)} entries mapped)</span></div>` +
        backBtn +
      `</div>` +
      `<div class="from-bundle-receipt-badges">${statusPill}</div>` +
      unmappedHtml +
      ignoredHtml;
    receiptEl.hidden = false;
  } else {
    receiptEl.hidden = true;
  }
  if (dom) {
    resetNote.innerHTML = state.loadedExternalSample
      ? `Loaded <code>${esc(state.loadedExternalSample.sample)}</code> from Viewer — encoding live in browser via <code>${esc(dom.codecName)}.wasm</code> (<code>shc_encode</code>).`
      : `Edited locally — encoding live in browser via <code>${esc(dom.codecName)}.wasm</code> (<code>shc_encode</code>).`;
    resetBtn.textContent = state.loadedExternalSample ? `Switch to ${dom.sampleName} preset` : "Reset to preset";
  } else {
    resetNote.innerHTML = `Edited locally — encoding live in browser via <code>fhir-generic.wasm</code> (<code>shc_encode</code> · Zstd-19 + 112K dict).`;
    resetBtn.textContent = "Reset to preset";
  }

  const jsonSummary = document.getElementById("json-summary")!;
  const jsonEditor = document.getElementById("json-editor") as HTMLTextAreaElement;
  if (dom) {
    jsonSummary.textContent = `Inspect or edit ${dom.codecName} model JSON (live WASM shc_encode)`;
    jsonEditor.setAttribute("aria-label", `${dom.codecName} model JSON`);
  } else {
    jsonSummary.textContent = "Inspect or edit FHIR Bundle JSON";
    jsonEditor.setAttribute("aria-label", "FHIR Bundle JSON");
  }

  const jsonErrEl = document.getElementById("json-error")!;
  if (state.jsonError) {
    jsonErrEl.textContent = state.jsonError;
    jsonErrEl.hidden = false;
  } else {
    jsonErrEl.hidden = true;
  }

  // Live prepareBundle metrics pills (for fhir-generic / custom FHIR)
  const metricsEl = document.getElementById("prepare-metrics")!;
  if (!genericOnlyControls.hidden && out && !state.jsonError) {
    const st = out.prepareStats;
    const pills: string[] = [];
    if (out.preparedJsonBytes > 0) {
      pills.push(`<span class="metric-pill">Prepared JSON <strong>${countFmt.format(out.preparedJsonBytes)} B</strong></span>`);
    }
    pills.push(`<span class="metric-pill">Rewritten refs <strong>${countFmt.format(st.rewrittenRefs)}</strong></span>`);
    pills.push(`<span class="metric-pill">Stripped IDs <strong>${countFmt.format(st.strippedIds)}</strong></span>`);
    const savedClass = st.savedBytes > 0 ? " is-saved" : "";
    const zstdExtra =
      out.compressionLabel === "zstd" && !state.preserveIds && out.zstdSavedVsPreserve && out.zstdSavedVsPreserve > 0
        ? ` (-${countFmt.format(out.zstdSavedVsPreserve)} B Zstd)`
        : "";
    pills.push(
      `<span class="metric-pill${savedClass}">Rewrite saved <strong>${st.savedBytes > 0 ? `${countFmt.format(st.savedBytes)} B` : "0 B"}${esc(zstdExtra)}</strong></span>`,
    );
    metricsEl.innerHTML = pills.join("");
  } else {
    metricsEl.innerHTML = "";
  }

  // 1b. QR Budget (fitToBudget) section
  renderBudgetPanel();

  // 2. Embedded Link section (universal across all 15 codecs!)
  document.querySelectorAll<HTMLButtonElement>("[data-link-mode]").forEach((btn) => {
    const m = btn.dataset.linkMode as LinkMode;
    btn.classList.toggle("is-active", m === effectiveLinkMode);
    btn.setAttribute("aria-checked", m === effectiveLinkMode ? "true" : "false");
    btn.disabled = isShlOnlyPreset && m !== "link-only";
  });

  const shlModeTag = document.getElementById("shl-mode-tag")!;
  if (effectiveLinkMode === "off") {
    shlModeTag.textContent = "All 15 Codecs";
  } else if (state.bindLocalShl) {
    shlModeTag.textContent = "Bound in Browser";
  } else {
    shlModeTag.textContent = "Static Demo Link";
  }

  const shlFields = document.getElementById("shl-fields")!;
  const shlOffNote = document.getElementById("shl-off-note")!;
  shlFields.hidden = effectiveLinkMode === "off";
  shlOffNote.hidden = effectiveLinkMode !== "off";

  const shlTargetSelect = document.getElementById("shl-target-select") as HTMLSelectElement;
  if (shlTargetSelect.value !== state.shlTargetId) {
    shlTargetSelect.value = state.shlTargetId;
  }
  const shlLabelInput = document.getElementById("shl-label-input") as HTMLInputElement;
  if (document.activeElement !== shlLabelInput && shlLabelInput.value !== state.shlLabel) {
    shlLabelInput.value = state.shlLabel;
  }

  const bindToggle = document.getElementById("bind-local-shl-toggle") as HTMLInputElement;
  bindToggle.checked = state.bindLocalShl;

  // Offline QR vs. Linked Record completeness & byte-size comparison callout
  const shlCompare = document.getElementById("shl-compare")!;
  if (effectiveLinkMode !== "off" && out) {
    const target = findShlTarget(state.shlTargetId);
    const qrLabel = out.qrL !== null ? `Version ${out.qrL}-L QR` : `>V40 link text`;
    const offlineTitle =
      effectiveLinkMode === "link-only"
        ? `Zero inline health data + ${countFmt.format(out.shlinkBytes)} B link`
        : `${out.offlineSummary} + ${countFmt.format(out.shlinkBytes)} B link`;
    const offlineMeta =
      effectiveLinkMode === "link-only"
        ? `${countFmt.format(out.cardBytes.length)} B total · ${qrLabel}`
        : `${countFmt.format(out.payloadBytes)} B inline payload + ${countFmt.format(out.shlinkBytes)} B link · ${countFmt.format(out.cardBytes.length)} B total (${qrLabel})${out.origFhirBytes > 0 ? ` · expands offline to ${fmtBytes(out.origFhirBytes)} FHIR (${countFmt.format(out.entries)} ${out.entries === 1 ? "entry" : "entries"})` : ""}`;

    const targetDisplayLabel = state.shlLabel.trim() || target.title;
    const onlineBindNote = state.bindLocalShl
      ? `1-tap online fetch bound to this QR via <code>binds_sha256</code>`
      : `Static pre-signed demo link (not bound to this custom QR)`;

    shlCompare.innerHTML =
      `<div class="shl-compare-col is-offline">` +
        `<span class="shl-compare-k">Offline QR carries</span>` +
        `<strong class="shl-compare-v">${esc(offlineTitle)}</strong>` +
        `<span class="shl-compare-d">${esc(offlineMeta)}</span>` +
      `</div>` +
      `<div class="shl-compare-col is-online">` +
        `<span class="shl-compare-k">Linked record adds online</span>` +
        `<strong class="shl-compare-v">${esc(targetDisplayLabel)}</strong>` +
        `<span class="shl-compare-d">${countFmt.format(target.targetEntries)} FHIR entries · ${fmtBytes(target.targetFhirBytes)} FHIR — ${onlineBindNote}</span>` +
      `</div>`;
    shlCompare.hidden = false;
  } else {
    shlCompare.hidden = true;
    shlCompare.innerHTML = "";
  }

  const shlStatusRow = document.getElementById("shl-status-row")!;
  const shlWireNote = document.getElementById("shl-wire-note")!;
  if (effectiveLinkMode !== "off" && out?.linkedRecord) {
    const lr = out.linkedRecord;
    if (lr.mode === "bound-local") {
      const chipText = lr.publishedLocal
        ? `Signed & bound to this card · stored locally (shc2-demo-shl:${lr.slug})`
        : `Signed & bound to this card (localStorage unavailable — open Viewer won't find ${lr.slug})`;
      shlStatusRow.innerHTML = `<span class="shl-status-chip${lr.publishedLocal ? "" : " is-static"}">${esc(chipText)}</span>`;
      const sizeBit = lr.remoteCardBytes !== null ? ` · ${countFmt.format(lr.remoteCardBytes)} B signed ${lr.remoteCodecName}` : "";
      shlWireNote.textContent =
        `Packed embedded link: ${countFmt.format(out.shlinkBytes)} B · AES-256-GCM · flag "${lr.flag}"${sizeBit} · ${lr.url.replace(/^https:\/\//, "")}`;
    } else {
      shlStatusRow.innerHTML =
        `<span class="shl-status-chip is-static">Static demo link (bound to its own demo card, not this composed card)</span>`;
      shlWireNote.textContent =
        `Packed embedded link: ${countFmt.format(out.shlinkBytes)} B · AES-256-GCM · flag "${lr.flag}" · ${lr.url.replace(/^https:\/\//, "")}`;
    }
  } else {
    shlStatusRow.innerHTML = "";
    shlWireNote.textContent = "";
  }

  // 3. Authentication wrapper section
  document.querySelectorAll<HTMLElement>("[data-auth-card]").forEach((card) => {
    const kind = card.dataset.authCard as CardAuthType;
    card.classList.toggle("is-selected", kind === state.authType);
    const radio = card.querySelector<HTMLInputElement>('input[type="radio"]');
    if (radio) radio.checked = kind === state.authType;
  });

  const signErrEl = document.getElementById("signing-error")!;
  if (state.signingError) {
    signErrEl.textContent = state.signingError;
    signErrEl.hidden = false;
  } else {
    signErrEl.hidden = true;
  }

  const hashListBox = document.getElementById("hash-list-box")!;
  hashListBox.hidden = state.authType !== "hash-listed";
  const revokeToggle = document.getElementById("revoke-toggle") as HTMLInputElement;
  revokeToggle.checked = state.hashListRevoked;
  document.getElementById("revoke-row")!.classList.toggle("is-revoked", state.hashListRevoked);

  if (state.authType === "hash-listed" && out?.bucket) {
    const b = out.bucket;
    const statusText = state.hashListRevoked
      ? b.publishedLocal
        ? `Revoked in localStorage (shc2-demo-bucket:${b.prefix})`
        : `Revoked bucket signed (not stored locally)`
      : b.publishedLocal
        ? `Published to localStorage (shc2-demo-bucket:${b.prefix})`
        : `Signed hash list ready (.well-known/shc2-hashes/${b.prefix}.json)`;
    document.getElementById("bucket-actions")!.innerHTML =
      `<span class="bucket-status-chip${state.hashListRevoked ? " is-revoked" : ""}">${esc(statusText)}</span>` +
      `<button type="button" class="small" id="download-bucket-btn">Download ${esc(b.prefix)}.json</button>` +
      `<button type="button" class="small" id="new-salt-btn">New 16 B salt</button>`;

    document.getElementById("bucket-summary")!.textContent =
      `Inspect static CDN file: .well-known/shc2-hashes/${b.prefix}.json (${countFmt.format(b.bucketJson.length)} B signed JWS)`;
    document.getElementById("bucket-content")!.innerHTML =
      `<p class="note" style="margin:0 0 0.4rem;">Decoded hash-list payload (<code>${b.payload.hashes.length}</code> active hashes${b.payload.revoked?.length ? `, <code>${b.payload.revoked.length}</code> revoked` : ""}, signed by <code>kid=${esc(DEMO_ISSUER_KID.slice(0, 14))}…</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(JSON.stringify(b.payload, null, 2))}</code></pre>` +
      `<p class="note" style="margin:0.5rem 0 0.4rem;">Exact static CDN JSON file (<code>.well-known/shc2-hashes/${esc(b.prefix)}.json</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(b.bucketJson)}</code></pre>`;
  }

  // PQ Budget Comparison Footnote (exact live wrapper overheads)
  const pqEl = document.getElementById("pq-budget")!;
  if (out) {
    const qrPrefix = siteRoot() + "#" + SCHEME;
    const { hashListBytes, signedEs384Bytes, signedBytes } = computeWrapperOverheads();
    const innerLen = out.innerBody.length;

    const fmtBudget = (totalBytes: number): string => {
      const v = qrVersionForCardBytes(totalBytes, qrPrefix, "L");
      return v !== null ? `${countFmt.format(totalBytes)} B · Version ${v}-L` : `${countFmt.format(totalBytes)} B · >Version 40 (Link)`;
    };

    const rows = [
      { key: "unsigned", name: "Unsigned card", val: fmtBudget(innerLen + 2) },
      { key: "hash-listed", name: `Hash-listed card (+${hashListBytes} B)`, val: fmtBudget(innerLen + hashListBytes + 2) },
      { key: "signed-es384", name: `Signed QR · ES384 (+${signedEs384Bytes} B)`, val: fmtBudget(innerLen + signedEs384Bytes + 2) },
      { key: "signed", name: `Signed · ML-DSA-65 (+${countFmt.format(signedBytes)} B)`, val: fmtBudget(innerLen + signedBytes + 2) },
    ];
    pqEl.innerHTML =
      `<p class="pq-budget-title">Authentication Size Comparison (this card's ${countFmt.format(innerLen)} B card body)</p>` +
      `<div class="pq-budget-grid">${rows
        .map(
          (r) =>
            `<div class="pq-row${r.key === state.authType ? " is-current" : ""}"><span class="pq-row-name">${esc(r.name)}</span><span class="pq-row-val">${esc(r.val)}</span></div>`,
        )
        .join("")}</div>`;
  } else {
    pqEl.innerHTML = "";
  }

  renderDemoStorageBar();
  renderPreviewOnly();
}

function renderPreviewOnly(): void {
  const panel = document.getElementById("preview-panel")!;
  const out = state.output;

  if (!out) {
    if (state.codecBusy) {
      panel.innerHTML = `<div class="preview-head"><h2>Live Card &amp; QR Output</h2><span class="sign-badge is-busy" role="status">${esc(state.codecBusy)}</span></div><p class="note">Downloading and verifying the WebAssembly codec module…</p>`;
      return;
    }
    panel.innerHTML = `<div class="preview-head"><h2>Live Card &amp; QR Output</h2></div><p class="note">Fix any JSON syntax or codec validation error on the left to compose a live card.</p>`;
    return;
  }

  // Signing / codec status badge
  let badgeClass = "";
  let badgeText = "Unsigned card · no issuer assertion";
  const hasBoundLink = out.linkedRecord?.mode === "bound-local";
  if (state.codecBusy) {
    badgeClass = " is-busy";
    badgeText = state.codecBusy;
  } else if (state.signingBusy) {
    badgeClass = " is-busy";
    badgeText =
      state.authType === "signed-es384" && !hasBoundLink
        ? "Signing with WebCrypto ES384…"
        : "Signing with ml-dsa-65-demo-signer.wasm…";
  } else if (state.authType === "hash-listed") {
    badgeClass = state.hashListRevoked ? " is-revoked" : " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = state.hashListRevoked
      ? `Revoked hash list signed${msPart}`
      : hasBoundLink
        ? `Hash list + bound link signed${msPart}`
        : `Hash list signed with ML-DSA-65${msPart}`;
  } else if (state.authType === "signed-es384") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = hasBoundLink
      ? `ES384 QR + bound link signed${msPart}`
      : `Signed with ES384 (transitional)${msPart}`;
  } else if (state.authType === "signed") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = hasBoundLink
      ? `Card + bound link signed${msPart}`
      : `Signed with ML-DSA-65 WASM${msPart}`;
  } else if (hasBoundLink) {
    badgeClass = " is-signed";
    const msPart = out.linkedRecord?.signMs != null ? ` in ${out.linkedRecord.signMs} ms` : "";
    badgeText = `Unsigned card · bound linked record signed${msPart}`;
  }

  // QR or >Version 40 Link Text Box
  const linkOnlyBadge =
    state.authType === "signed"
      ? "Signed card · Inline ML-DSA-65 (3,309 B sig)"
      : state.authType === "signed-es384"
        ? "Signed card · Inline ES384 (96 B sig · transitional)"
        : "Exceeds QR Capacity";
  const linkOnlyAlgNote =
    state.authType === "signed-es384"
      ? "the Viewer verifies <code>ES384</code> offline via WebCrypto before running the codec."
      : state.authType === "signed"
        ? "the Viewer verifies <code>ML-DSA-65</code> offline before running the codec."
        : state.authType === "hash-listed"
          ? "the Viewer checks the issuer's signed hash list before running the codec."
          : "the Viewer decodes it locally in your browser.";
  const qrHtml = out.qr
    ? `<div class="qr-stage">
        <div class="qr" role="img" aria-label="QR code version ${out.qr.version} holding ${countFmt.format(out.cardBytes.length)} bytes">${qrToSvg(out.qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
        <p class="qr-caption">Version ${out.qr.version}-L · ${out.qr.size}×${out.qr.size} modules · ${countFmt.format(out.digits.length)} digits</p>
      </div>`
    : `<div class="qr-stage">
        <div class="qr-link-only">
          <span class="qr-link-only-badge">${linkOnlyBadge}</span>
          <h3>Exceeds Version 40 QR — uses <code>shc2:/b/</code> link text</h3>
          <p>This card is <strong>${countFmt.format(out.cardBytes.length)} bytes</strong> (${countFmt.format(out.linkText.length)} link chars), above the ~2,910-byte Version 40-L QR limit with a viewer URL prefix. Share via <code>shc2:/b/</code> link text, NFC tap, or messaging—${linkOnlyAlgNote}</p>
        </div>
      </div>`;

  // KPI Tiles
  const qrVal = out.qrL !== null ? `V${out.qrL}-L` : "Link Text";
  const qrSub =
    out.qrL !== null
      ? out.qrM !== null
        ? `V${out.qrM}-M · fits QR`
        : `>V40 at EC-M`
      : `shc2:/b/ (${countFmt.format(out.linkText.length)} ch)`;

  let ratioVal = "Link only";
  let ratioSub = "No inline health data";
  if (out.origFhirBytes > 0) {
    const ratio = out.origFhirBytes / out.cardBytes.length;
    ratioVal = ratio >= 10 ? `${ratio.toFixed(0)}×` : `${ratio.toFixed(1)}×`;
    ratioSub = `vs ${fmtBytes(out.origFhirBytes)} FHIR`;
  }

  // Stacked Horizontal Byte Breakdown Bar
  const total = out.cardBytes.length;
  const segments = [
    { key: "auth", cls: "seg-auth", label: "Auth Wrapper", bytes: out.authBytes },
    { key: "codec", cls: "seg-codec", label: "Codec Ref", bytes: out.codecRefBytes },
    { key: "shlink", cls: "seg-shlink", label: "Embedded Link", bytes: out.shlinkBytes },
    { key: "payload", cls: "seg-payload", label: "Codec Input", bytes: out.payloadBytes },
    { key: "check", cls: "seg-check", label: "2 B Check", bytes: out.checkBytes },
  ].filter((s) => s.bytes > 0);

  const barHtml = segments
    .map((s) => {
      const pct = Math.max(0.5, (s.bytes / total) * 100);
      return `<span class="stacked-seg ${s.cls}" style="width:${pct.toFixed(2)}%" title="${esc(s.label)}: ${countFmt.format(s.bytes)} B (${((s.bytes / total) * 100).toFixed(1)}%)"></span>`;
    })
    .join("");

  const legendHtml = segments
    .map(
      (s) =>
        `<li><span class="legend-swatch ${s.cls}" aria-hidden="true"></span><span>${esc(s.label)} <code>${countFmt.format(s.bytes)} B</code></span></li>`,
    )
    .join("");

  panel.innerHTML = `<div class="preview-head">
  <h2>Live Card &amp; QR Output</h2>
  <span class="sign-badge${badgeClass}" role="status">${esc(badgeText)}</span>
</div>
${qrHtml}
<div class="preview-kpis">
  <div class="kpi-tile">
    <span class="k">Total Card</span>
    <span class="v">${countFmt.format(out.cardBytes.length)} B</span>
    <span class="d">${out.isLinkOnly ? "shc2:/b/ link" : `${countFmt.format(out.digits.length)} digits`}</span>
  </div>
  <div class="kpi-tile">
    <span class="k">QR Version</span>
    <span class="v">${esc(qrVal)}</span>
    <span class="d">${esc(qrSub)}</span>
  </div>
  <div class="kpi-tile">
    <span class="k">Compression</span>
    <span class="v">${esc(ratioVal)}</span>
    <span class="d">${esc(ratioSub)}</span>
  </div>
</div>

<div class="breakdown-wrap">
  <p class="breakdown-title">Wire Byte Breakdown (${countFmt.format(total)} B total)</p>
  <div class="stacked-bar" role="img" aria-label="${esc(segments.map((s) => `${s.label} ${s.bytes} bytes`).join(", "))}">${barHtml}</div>
  <ul class="breakdown-legend">${legendHtml}</ul>
</div>

<div class="preview-actions">
  <a class="button primary" id="open-viewer-btn" href="${esc(out.viewerHref)}">Open this card in Viewer →</a>
  <div class="preview-secondary-actions">
    <button type="button" class="small" id="copy-link-btn">Copy shc2:/b/ link</button>
    <button type="button" class="small" id="copy-digits-btn"${out.isLinkOnly ? " disabled" : ""}>Copy shc2:/ digits</button>
  </div>
  <p class="copy-feedback" id="copy-feedback" role="status" aria-live="polite"></p>
</div>`;
}

/* ---------- Event Binding ---------- */

let jsonDebounceTimer = 0;

function bindEvents(): void {
  const presetSelect = document.getElementById("preset-select") as HTMLSelectElement;
  const rewriteToggle = document.getElementById("rewrite-toggle") as HTMLInputElement;
  const jsonEditor = document.getElementById("json-editor") as HTMLTextAreaElement;
  const jsonDetails = document.getElementById("json-details") as HTMLDetailsElement;
  const resetPresetBtn = document.getElementById("reset-preset-btn") as HTMLButtonElement;
  const shlTargetSelect = document.getElementById("shl-target-select") as HTMLSelectElement;
  const shlLabelInput = document.getElementById("shl-label-input") as HTMLInputElement;
  const bindLocalShlToggle = document.getElementById("bind-local-shl-toggle") as HTMLInputElement;
  const revokeToggle = document.getElementById("revoke-toggle") as HTMLInputElement;

  presetSelect.addEventListener("change", () => {
    state.presetId = presetSelect.value;
    state.jsonDirty = false;
    state.jsonError = null;
    state.handoffBanner = null;
    state.loadedExternalSample = null;
    state.pendingExternalSample = null;
    state.projectionResult = null;
    state.projectedFromFhirJson = null;
    state.budgetStepsOpen = false;
    const gen = findGenericPreset(state.presetId);
    const dom = findDomainPreset(state.presetId);
    if (gen) {
      state.originalJsonText = gen.rawJson;
      state.jsonText = gen.rawJson;
      jsonEditor.value = gen.rawJson;
      if (gen.shlinkOnly) {
        state.linkMode = "link-only";
      } else if (state.linkMode === "link-only") {
        state.linkMode = "off";
      }
      jsonDetails.open = false;
    } else if (dom) {
      state.originalJsonText = prettyDomainModel(dom);
      state.jsonText = state.originalJsonText;
      jsonEditor.value = state.jsonText;
      if (state.linkMode === "link-only") state.linkMode = "off";
      maybeSyncDefaultTargetForPreset(dom);
      shlTargetSelect.value = state.shlTargetId;
      if (!state.shlLabelCustomized) {
        shlLabelInput.value = state.shlLabel;
      }
      jsonDetails.open = false;
    } else if (state.presetId === CUSTOM_ID) {
      state.originalJsonText = CUSTOM_STARTER_JSON;
      state.jsonText = CUSTOM_STARTER_JSON;
      jsonEditor.value = CUSTOM_STARTER_JSON;
      state.jsonDirty = true;
      if (state.linkMode === "link-only") state.linkMode = "off";
      jsonDetails.open = true;
    }
    resetBudgetState(false);
    void recompute();
  });

  rewriteToggle.addEventListener("change", () => {
    state.preserveIds = !rewriteToggle.checked;
    if (isBudgetActive()) {
      void applyBudgetAndRecompute();
    } else {
      void recompute();
    }
  });

  jsonEditor.addEventListener("input", () => {
    state.jsonText = jsonEditor.value;
    state.originalJsonText = jsonEditor.value;
    resetBudgetState(false);
    state.jsonDirty = computeJsonDirty(state.jsonText);
    clearTimeout(jsonDebounceTimer);
    jsonDebounceTimer = window.setTimeout(() => void recompute(), 180);
  });

  resetPresetBtn.addEventListener("click", () => {
    const gen = findGenericPreset(state.presetId);
    const dom = findDomainPreset(state.presetId);
    if (gen) {
      state.originalJsonText = gen.rawJson;
      state.jsonText = gen.rawJson;
      jsonEditor.value = gen.rawJson;
    } else if (dom) {
      state.originalJsonText = prettyDomainModel(dom);
      state.jsonText = state.originalJsonText;
      jsonEditor.value = state.jsonText;
    } else {
      return;
    }
    resetBudgetState(false);
    state.loadedExternalSample = null;
    state.projectionResult = null;
    state.projectedFromFhirJson = null;
    state.handoffBanner = null;
    state.jsonDirty = false;
    state.jsonError = null;
    void recompute();
  });

  shlTargetSelect.addEventListener("change", () => {
    state.shlTargetId = shlTargetSelect.value;
    state.shlTargetCustomized = true;
    const t = findShlTarget(state.shlTargetId);
    if (!state.shlLabelCustomized || !state.shlLabel.trim()) {
      state.shlLabel = t.label;
      state.shlLabelCustomized = false;
      shlLabelInput.value = t.label;
    }
    if (isBudgetActive()) {
      void applyBudgetAndRecompute();
    } else {
      void recompute();
    }
  });

  shlLabelInput.addEventListener("input", () => {
    state.shlLabel = shlLabelInput.value;
    const curTarget = findShlTarget(state.shlTargetId);
    state.shlLabelCustomized = state.shlLabel.trim() !== "" && state.shlLabel !== curTarget.label;
    clearTimeout(jsonDebounceTimer);
    jsonDebounceTimer = window.setTimeout(() => {
      if (isBudgetActive()) {
        void applyBudgetAndRecompute();
      } else {
        void recompute();
      }
    }, 120);
  });

  bindLocalShlToggle.addEventListener("change", () => {
    state.bindLocalShl = bindLocalShlToggle.checked;
    if (isBudgetActive()) {
      void applyBudgetAndRecompute();
    } else {
      void recompute();
    }
  });

  revokeToggle.addEventListener("change", () => {
    state.hashListRevoked = revokeToggle.checked;
    void recompute();
  });

  document.addEventListener(
    "toggle",
    (ev) => {
      const t = ev.target as HTMLElement | null;
      if (t && t.id === "budget-steps-details") {
        state.budgetStepsOpen = (t as HTMLDetailsElement).open;
      }
    },
    true,
  );

  document.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.name === "auth-type") {
      state.authType = t.value as CardAuthType;
      void recompute();
      return;
    }
    const stepId = t.dataset?.budgetStep;
    if (stepId) {
      const currentSelected = new Set<string>(
        state.budgetMode === "manual"
          ? state.budgetManualStepIds
          : (state.budgetResult?.active.appliedStepIds ?? []),
      );
      if (t.checked) {
        currentSelected.add(stepId);
      } else {
        currentSelected.delete(stepId);
      }
      state.budgetStepsOpen = true;
      if (currentSelected.size === 0 && state.budgetTarget === "off") {
        resetBudgetState(true);
        void recompute();
      } else {
        state.budgetMode = "manual";
        state.budgetManualStepIds = [...currentSelected];
        void applyBudgetAndRecompute();
      }
    }
  });

  document.addEventListener("click", async (ev) => {
    const el = ev.target as Element;

    if (el.closest("#dismiss-handoff-btn")) {
      state.handoffBanner = null;
      renderDynamicRegions();
      return;
    }

    const projectBtn = el.closest<HTMLButtonElement>("#run-from-bundle-btn");
    if (projectBtn) {
      const targetCodec = projectBtn.dataset.projectCodec;
      const proc = FROM_BUNDLE_PROCESSORS.find((p) => p.codecName === targetCodec);
      const domPreset = DOMAIN_PRESETS.find((d) => d.codecName === targetCodec);
      if (proc && domPreset) {
        try {
          const sourceFhir = state.originalJsonText || state.jsonText;
          const parsed = JSON.parse(sourceFhir);
          const result = proc.fromBundle(parsed);
          const pretty = JSON.stringify(result.model, null, 2);
          state.projectedFromFhirJson = sourceFhir;
          state.projectionResult = result;
          state.presetId = domPreset.id;
          presetSelect.value = domPreset.id;
          state.originalJsonText = pretty;
          state.jsonText = pretty;
          state.jsonDirty = true;
          state.jsonError = null;
          state.handoffBanner = null;
          state.loadedExternalSample = null;
          jsonEditor.value = pretty;
          jsonDetails.open = false;
          if (state.linkMode === "link-only") state.linkMode = "off";
          maybeSyncDefaultTargetForPreset(domPreset);
          shlTargetSelect.value = state.shlTargetId;
          if (!state.shlLabelCustomized) shlLabelInput.value = state.shlLabel;
          resetBudgetState(false);
          void recompute();
        } catch (err) {
          state.jsonError = `fromBundle projection failed: ${(err as Error).message}`;
          renderDynamicRegions();
        }
      }
      return;
    }

    if (el.closest("#back-to-fhir-btn")) {
      const savedFhir = state.projectedFromFhirJson;
      if (savedFhir) {
        state.presetId = CUSTOM_ID;
        presetSelect.value = CUSTOM_ID;
        state.originalJsonText = savedFhir;
        state.jsonText = savedFhir;
        state.jsonDirty = true;
        state.jsonError = null;
        state.projectionResult = null;
        state.projectedFromFhirJson = null;
        jsonEditor.value = savedFhir;
        jsonDetails.open = true;
        resetBudgetState(false);
        void recompute();
      }
      return;
    }

    const budgetTargetBtn = el.closest<HTMLButtonElement>("[data-budget-target]");
    if (budgetTargetBtn) {
      const raw = budgetTargetBtn.dataset.budgetTarget;
      const nextTarget: BudgetTarget =
        raw === "22" ? 22 : raw === "25" ? 25 : raw === "35" ? 35 : "off";
      if (nextTarget === "off") {
        resetBudgetState(true);
        void recompute();
      } else {
        state.budgetTarget = nextTarget;
        state.budgetMode = "auto";
        state.budgetManualStepIds = [];
        void applyBudgetAndRecompute();
      }
      return;
    }

    if (el.closest("#budget-reset-btn")) {
      resetBudgetState(true);
      void recompute();
      return;
    }

    if (el.closest("#budget-attach-shlink-btn")) {
      const dom = findDomainPreset(state.presetId);
      state.linkMode = "summary-with-link";
      if (dom?.defaultShlTargetId) {
        maybeSyncDefaultTargetForPreset(dom, true);
        shlTargetSelect.value = state.shlTargetId;
        shlLabelInput.value = state.shlLabel;
      }
      if (isBudgetActive()) {
        void applyBudgetAndRecompute();
      } else {
        void recompute();
      }
      return;
    }

    if (el.closest("#budget-link-only-btn")) {
      state.linkMode = "link-only";
      resetBudgetState(true);
      void recompute();
      return;
    }

    const segBtn = el.closest<HTMLButtonElement>("[data-link-mode]");
    if (segBtn && !segBtn.disabled) {
      const mode = segBtn.dataset.linkMode as LinkMode;
      if (state.linkMode !== mode) {
        state.linkMode = mode;
        if (mode === "link-only") {
          resetBudgetState(true);
          void recompute();
        } else if (isBudgetActive()) {
          void applyBudgetAndRecompute();
        } else {
          void recompute();
        }
      }
      return;
    }

    if (el.closest("#new-salt-btn")) {
      state.hashListSalt = crypto.getRandomValues(new Uint8Array(16));
      void recompute();
      return;
    }

    if (el.closest("#clear-demo-storage-btn")) {
      const cleared = clearDemoStorage();
      if (state.output?.bucket) state.output.bucket.publishedLocal = false;
      if (state.output?.linkedRecord) state.output.linkedRecord.publishedLocal = false;
      state.clearMessage = cleared > 0 ? `Cleared ${cleared} local demo ${cleared === 1 ? "entry" : "entries"}.` : "Already empty.";
      renderDynamicRegions();
      return;
    }

    if (el.closest("#download-bucket-btn") && state.output?.bucket) {
      const { prefix, bucketJson } = state.output.bucket;
      const blob = new Blob([bucketJson], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${prefix}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }

    if (el.closest("#copy-link-btn") && state.output) {
      const fb = document.getElementById("copy-feedback");
      try {
        await navigator.clipboard.writeText(state.output.linkText);
        if (fb) fb.textContent = "Copied shc2:/b/ link to clipboard!";
      } catch {
        if (fb) fb.textContent = "Clipboard unavailable — copy the Viewer button link.";
      }
      setTimeout(() => {
        const cur = document.getElementById("copy-feedback");
        if (cur) cur.textContent = "";
      }, 2500);
      return;
    }

    if (el.closest("#copy-digits-btn") && state.output && !state.output.isLinkOnly) {
      const fb = document.getElementById("copy-feedback");
      try {
        await navigator.clipboard.writeText(`${SCHEME}${state.output.digits}`);
        if (fb) fb.textContent = "Copied shc2:/ digits to clipboard!";
      } catch {
        if (fb) fb.textContent = "Clipboard unavailable.";
      }
      setTimeout(() => {
        const cur = document.getElementById("copy-feedback");
        if (cur) cur.textContent = "";
      }, 2500);
      return;
    }
  });
}

/* ---------- URL & sessionStorage Handoff (?codec=, ?sample=, ?from=view) ---------- */

interface ComposeHandoffPayload {
  kind?: "fhir-bundle" | "codec-preset";
  codec?: string;
  sample?: string;
  bundleJson?: string;
  title?: string;
}

function selectCodecAndSample(codecRaw?: string, sampleRaw?: string): boolean {
  const codec = codecRaw?.trim().toLowerCase();
  const sample = sampleRaw?.trim();

  if (codec === "fhir-generic" || codec === "generic" || codec === "baseline") {
    const gen =
      (sample
        ? GENERIC_PRESETS.find(
            (p) => p.name === sample || p.id === sample || p.id === `generic:${sample}`,
          )
        : undefined) ?? GENERIC_PRESETS[0]!;
    state.presetId = gen.id;
    state.originalJsonText = gen.rawJson;
    state.jsonText = gen.rawJson;
    state.jsonDirty = false;
    state.linkMode = gen.shlinkOnly ? "link-only" : "off";
    return true;
  }

  if (codec) {
    const exact = sample
      ? DOMAIN_PRESETS.find((d) => d.codecName === codec && d.sampleName === sample)
      : undefined;
    const dom = exact ?? DOMAIN_PRESETS.find((d) => d.codecName === codec);
    if (dom) {
      state.presetId = dom.id;
      state.originalJsonText = prettyDomainModel(dom);
      state.jsonText = state.originalJsonText;
      state.jsonDirty = false;
      state.linkMode = "off";
      maybeSyncDefaultTargetForPreset(dom);
      return true;
    }
  }

  if (sample) {
    const gen = GENERIC_PRESETS.find(
      (p) => p.name === sample || p.id === sample || p.id === `generic:${sample}`,
    );
    if (gen) {
      state.presetId = gen.id;
      state.originalJsonText = gen.rawJson;
      state.jsonText = gen.rawJson;
      state.jsonDirty = false;
      state.linkMode = gen.shlinkOnly ? "link-only" : "off";
      return true;
    }
    const dom = DOMAIN_PRESETS.find((d) => d.sampleName === sample || d.id === sample);
    if (dom) {
      state.presetId = dom.id;
      state.originalJsonText = prettyDomainModel(dom);
      state.jsonText = state.originalJsonText;
      state.jsonDirty = false;
      state.linkMode = "off";
      maybeSyncDefaultTargetForPreset(dom);
      return true;
    }
  }

  return false;
}

function applyInitialHandoff(): void {
  const params = new URLSearchParams(location.search);
  const fromParam = params.get("from");
  const codecParam = params.get("codec") ?? undefined;
  const sampleParam = params.get("sample") ?? undefined;

  if (fromParam === "view") {
    try {
      const raw = sessionStorage.getItem(COMPOSE_HANDOFF_KEY);
      if (raw) {
        const handoff = JSON.parse(raw) as ComposeHandoffPayload;
        if (
          handoff?.kind === "fhir-bundle" &&
          typeof handoff.bundleJson === "string" &&
          handoff.bundleJson.trim().length > 0
        ) {
          state.presetId = CUSTOM_ID;
          try {
            state.jsonText = JSON.stringify(JSON.parse(handoff.bundleJson), null, 2);
          } catch {
            state.jsonText = handoff.bundleJson;
          }
          state.originalJsonText = state.jsonText;
          state.jsonDirty = true;
          state.linkMode = "off";
          state.openJsonOnMount = true;
          state.handoffBanner = handoff.title
            ? `Loaded from Viewer: ${handoff.title} — ready to edit, attach a link, or sign.`
            : "Loaded FHIR Bundle from Viewer — ready to edit, attach a link, or sign.";
          return;
        }
        if (handoff?.kind === "codec-preset" || handoff?.codec || handoff?.sample) {
          const reqCodec = handoff.codec ?? codecParam;
          const reqSample = handoff.sample ?? sampleParam;
          if (selectCodecAndSample(reqCodec, reqSample)) {
            const dom = findDomainPreset(state.presetId);
            if (dom && reqSample && dom.sampleName !== reqSample) {
              state.pendingExternalSample = {
                codec: dom.codecName,
                sample: reqSample,
                title: handoff.title,
              };
              state.handoffBanner = `Loading ${handoff.title || reqSample} (${dom.codecName}) from Viewer…`;
            } else if (handoff.title) {
              state.handoffBanner = `Loaded from Viewer: ${handoff.title}`;
            }
            return;
          }
        }
      }
    } catch {
      // Ignore storage or JSON errors and fall back to URL parameters
    }
  }

  if (codecParam || sampleParam) {
    if (selectCodecAndSample(codecParam, sampleParam)) {
      const dom = findDomainPreset(state.presetId);
      const gen = findGenericPreset(state.presetId);
      if (dom) {
        if (sampleParam && dom.sampleName !== sampleParam) {
          state.pendingExternalSample = { codec: dom.codecName, sample: sampleParam };
          state.handoffBanner = `Loading ${dom.codecName}/${sampleParam}…`;
        } else {
          state.handoffBanner = `Loaded ${dom.codecName} preset (${dom.sampleName}) — edit model JSON, attach a linked record, or sign live in browser.`;
        }
      } else if (gen) {
        state.handoffBanner = `Loaded fhir-generic preset (${gen.name}).`;
      }
    }
  }
}

async function hydratePendingExternalSample(): Promise<void> {
  const req = state.pendingExternalSample;
  if (!req) return;
  state.pendingExternalSample = null;
  const dom = findDomainPreset(state.presetId);
  if (!dom || dom.codecName !== req.codec) return;

  try {
    const res = await fetch(`../codecs/${encodeURIComponent(req.codec)}/examples/${encodeURIComponent(req.sample)}.model.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = await res.json();
    // Bail if user switched presets while fetching
    if (findDomainPreset(state.presetId)?.codecName !== req.codec) return;
    const pretty = JSON.stringify(parsed, null, 2);
    state.originalJsonText = pretty;
    state.jsonText = pretty;
    state.jsonDirty = true;
    state.loadedExternalSample = req;
    state.handoffBanner = `Loaded from Viewer: ${req.title || req.sample} (${req.codec}) — ready to edit, thin with fitToBudget, attach a link, or sign.`;
    const jsonEditor = document.getElementById("json-editor") as HTMLTextAreaElement | null;
    if (jsonEditor) jsonEditor.value = pretty;
    resetBudgetState(false);
    await recompute();
  } catch {
    if (findDomainPreset(state.presetId)?.codecName !== req.codec) return;
    state.handoffBanner = `Opened ${dom.codecName} preset (${dom.sampleName}) from Viewer — edit model JSON, attach a linked record, or sign live in browser.`;
    renderDynamicRegions();
  }
}

/* ---------- Boot ---------- */

applyInitialHandoff();
mountShell();
if (state.pendingExternalSample) {
  void hydratePendingExternalSample();
} else {
  void recompute();
}
