/**
 * compose/src/main.ts — Zero-server interactive SHC vNext (v0.2) Card Composer.
 *
 * Runs 100% locally in the browser:
 *  - Codec #1 (fhir-generic) presets with pre-compressed Zstd-19+112K (resource:# AND preserveIds)
 *    plus live browser encoding of any edited/custom FHIR R4/R5 Bundle (compress: "none" + prepareBundle)
 *  - Codec #2 (cycle-log) + 6 SHA-256 extension domain codec presets
 *  - 1A Embedded SMART Health Link composer (Off / Hybrid / SHLink-only) targeting the 4 static demo-shl/*.jwe files
 *  - Live browser FIPS 204 ML-DSA-65 signing via verify/ml-dsa-65-demo-signer.wasm + verify/demo-key.jwk.json:
 *    Mode A (Unsigned), Mode E (k-anonymous signed hash bucket with live revocation + localStorage publish + download),
 *    and Mode D (Inline ML-DSA-65 shc2:/b/ link)
 */
import {
  DEMO_ISSUER,
  DEMO_ISSUER_KID,
  DEMO_ISSUER_URL,
  DOMAIN_PRESETS,
  GENERIC_PRESETS,
  SHL_TARGETS,
  type DomainPreset,
  type GenericPreset,
  type ShlTargetPreset,
} from "./generated/presets.ts";
import {
  encodeGenericWire,
  encodeShlinkBits,
  FLAG_HAS_BUNDLE,
  FLAG_HAS_SHLINK,
} from "../../codecs/fhir-generic/wire.ts";
import { type PrepareStats } from "../../codecs/fhir-generic/prepare.ts";
import {
  pack,
  packAuthHashCheck,
  packInnerBody,
  type CodecRef,
} from "../../src/card.ts";
import {
  computeSaltedCardHash,
  kidPrefix8,
  type HashBucketPayload,
} from "../../src/auth.ts";
import { hex, sha256 } from "../../src/host.ts";
import {
  encodeQr,
  qrDataCapacityBits,
  qrSegmentsBitLength,
  qrToSvg,
  type QrCode,
  type QrSegment,
} from "../../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../src/transport.ts";
import {
  decodeMlDsa65PrivateKey,
  ML_DSA_65_DEMO_SIGNER_WASM_SHA256,
  signCardInlineBrowser,
  signHashBucketBrowser,
  type AkpPrivateJwk,
} from "../../verify/demo-signer.ts";

/* ---------- Constants & Utilities ---------- */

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
const countFmt = new Intl.NumberFormat("en-US");

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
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

/* ---------- Composer State ---------- */

type ShlMode = "off" | "hybrid" | "shlink-only";
type AuthMode = "A" | "E" | "D";

interface ModeEBucketInfo {
  prefix: string;
  hashHex: string;
  payload: HashBucketPayload;
  bucketJson: string;
  publishedLocal: boolean;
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
  preparedJsonBytes: number;
  prepareStats: PrepareStats;
  compressionLabel: "zstd" | "raw" | "domain" | "shlink-only";
  zstdSavedVsPreserve: number | null;
  qr: QrCode | null;
  qrL: number | null;
  qrM: number | null;
  digits: string;
  linkText: string;
  viewerHref: string;
  isLinkOnly: boolean;
  signMs: number | null;
  bucket: ModeEBucketInfo | null;
}

interface ComposerState {
  presetId: string;
  preserveIds: boolean;
  jsonText: string;
  jsonDirty: boolean;
  jsonError: string | null;
  shlMode: ShlMode;
  shlTargetId: string;
  shlLabel: string;
  authMode: AuthMode;
  modeESalt: Uint8Array;
  modeERevoked: boolean;
  signingBusy: boolean;
  signingError: string | null;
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
  jsonText: initialGenericPreset().rawJson,
  jsonDirty: false,
  jsonError: null,
  shlMode: "off",
  shlTargetId: initialShlTarget().id,
  shlLabel: initialShlTarget().label,
  authMode: "A",
  modeESalt: crypto.getRandomValues(new Uint8Array(16)),
  modeERevoked: false,
  signingBusy: false,
  signingError: null,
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

function isCodec1Mode(): boolean {
  return state.presetId === CUSTOM_ID || Boolean(findGenericPreset(state.presetId));
}

/* ---------- Core Composition & Live Signing Pipeline ---------- */

let recomputeSeq = 0;

function buildInnerPayload(): {
  innerBody: Uint8Array;
  codecRefBytes: number;
  shlinkBytes: number;
  origFhirBytes: number;
  preparedJsonBytes: number;
  prepareStats: PrepareStats;
  compressionLabel: "zstd" | "raw" | "domain" | "shlink-only";
  zstdSavedVsPreserve: number | null;
} {
  const zeroStats: PrepareStats = { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 };

  // Domain codec preset (Codec #2 cycle-log or SHA-256 extension)
  const dom = findDomainPreset(state.presetId);
  if (dom) {
    const codecRef: CodecRef =
      "id" in dom.codecRef
        ? { id: dom.codecRef.id }
        : { sha256: hexToBytes(dom.codecRef.sha256Hex) };
    const input = b64ToBytes(dom.inputB64);
    const innerBody = packInnerBody({ codec: codecRef, input });
    const codecRefBytes = "id" in codecRef ? 1 : 33;
    return {
      innerBody,
      codecRefBytes,
      shlinkBytes: 0,
      origFhirBytes: dom.fhirBytes,
      preparedJsonBytes: dom.fhirBytes,
      prepareStats: zeroStats,
      compressionLabel: "domain",
      zstdSavedVsPreserve: null,
    };
  }

  // Codec #1 (fhir-generic) preset or Custom FHIR R4/R5 JSON
  const gen = findGenericPreset(state.presetId);
  const target = findShlTarget(state.shlTargetId);
  const effectiveShlMode: ShlMode = gen?.shlinkOnly ? "shlink-only" : state.shlMode;
  const activeShlink =
    effectiveShlMode === "off"
      ? undefined
      : {
          url: target.url,
          key: target.key,
          flag: target.flag,
          exp: target.exp,
          ...(state.shlLabel.trim() ? { label: state.shlLabel.trim().slice(0, 128) } : {}),
        };

  // SHLink-only mode (no inline FHIR Bundle)
  if (effectiveShlMode === "shlink-only" && activeShlink) {
    const shlWire = encodeShlinkBits(activeShlink);
    const payload = new Uint8Array(1 + shlWire.length);
    payload[0] = FLAG_HAS_SHLINK;
    payload.set(shlWire, 1);
    const innerBody = packInnerBody({ codec: { id: 1 }, input: payload });
    return {
      innerBody,
      codecRefBytes: 1,
      shlinkBytes: shlWire.length,
      origFhirBytes: 0,
      preparedJsonBytes: 0,
      prepareStats: zeroStats,
      compressionLabel: "shlink-only",
      zstdSavedVsPreserve: null,
    };
  }

  // Pre-compressed Zstd-19 + 112 KiB FHIR dict fast path for unmodified Codec #1 presets
  if (gen && !gen.shlinkOnly && !state.jsonDirty) {
    const zstdRew = b64ToBytes(gen.zstdRewrittenB64);
    const zstdPres = b64ToBytes(gen.zstdPreservedB64);
    const bundleWire = state.preserveIds ? zstdPres : zstdRew;
    const shlWire = activeShlink ? encodeShlinkBits(activeShlink) : new Uint8Array(0);
    const flags = FLAG_HAS_BUNDLE | (activeShlink ? FLAG_HAS_SHLINK : 0);
    const payload = new Uint8Array(1 + shlWire.length + bundleWire.length);
    payload[0] = flags;
    payload.set(shlWire, 1);
    payload.set(bundleWire, 1 + shlWire.length);
    const innerBody = packInnerBody({ codec: { id: 1 }, input: payload });
    const stats = state.preserveIds ? zeroStats : gen.rewrittenStats;
    const preparedJsonBytes = state.preserveIds ? gen.origJsonBytes : gen.preparedJsonBytes;
    return {
      innerBody,
      codecRefBytes: 1,
      shlinkBytes: shlWire.length,
      origFhirBytes: gen.origJsonBytes,
      preparedJsonBytes,
      prepareStats: stats,
      compressionLabel: "zstd",
      zstdSavedVsPreserve: zstdPres.length - zstdRew.length,
    };
  }

  // Live browser encoding for edited preset JSON or Custom FHIR R4/R5 JSON (raw UTF-8 + prepareBundle)
  let parsed: any;
  try {
    parsed = JSON.parse(state.jsonText);
  } catch (e) {
    throw new Error(`Invalid JSON: ${(e as Error).message}`);
  }
  if (!parsed || typeof parsed !== "object" || parsed.resourceType !== "Bundle" || !Array.isArray(parsed.entry)) {
    throw new Error('Expected a FHIR Bundle JSON object with "resourceType": "Bundle" and an "entry" array.');
  }
  const origFhirBytes = utf8.encode(JSON.stringify(parsed)).length;
  const enc = encodeGenericWire(
    activeShlink ? { bundle: parsed, shlink: activeShlink } : parsed,
    { compress: "none", preserveIds: state.preserveIds },
  );
  // Also compute prepareStats when preserveIds is false (already returned in enc.prepareStats)
  const innerBody = packInnerBody({ codec: { id: 1 }, input: enc.payload });
  return {
    innerBody,
    codecRefBytes: 1,
    shlinkBytes: enc.shlinkWireBytes,
    origFhirBytes,
    preparedJsonBytes: enc.bundleJsonBytes,
    prepareStats: enc.prepareStats,
    compressionLabel: "raw",
    zstdSavedVsPreserve: null,
  };
}

async function recompute(): Promise<void> {
  const seq = ++recomputeSeq;
  state.jsonError = null;
  state.signingError = null;

  let built: ReturnType<typeof buildInnerPayload>;
  try {
    built = buildInnerPayload();
  } catch (e) {
    state.jsonError = (e as Error).message;
    renderDynamicRegions();
    return;
  }

  const { innerBody, codecRefBytes, shlinkBytes } = built;
  const payloadBytes = innerBody.length - codecRefBytes - shlinkBytes;
  const checkBytes = 2;

  let cardBytes: Uint8Array;
  let signMs: number | null = null;
  let bucket: ModeEBucketInfo | null = null;

  if (state.authMode === "A") {
    const codecRef: CodecRef = (() => {
      const dom = findDomainPreset(state.presetId);
      if (dom) {
        return "id" in dom.codecRef
          ? { id: dom.codecRef.id }
          : { sha256: hexToBytes(dom.codecRef.sha256Hex) };
      }
      return { id: 1 };
    })();
    cardBytes = pack({ codec: codecRef, input: innerBody.subarray(codecRefBytes) });
  } else {
    state.signingBusy = true;
    renderPreviewOnly();
    try {
      const assets = await loadSignerAssets();
      if (seq !== recomputeSeq) return;

      if (state.authMode === "E") {
        const hashHex = hex(await computeSaltedCardHash(state.modeESalt, innerBody));
        const prefix = hashHex.slice(0, 4);
        const decoys = await generateDecoyHashes(prefix, hashHex);
        const bucketPayload: HashBucketPayload = state.modeERevoked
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
          privateKey: assets.privKeyBytes,
          kid: DEMO_ISSUER_KID,
          wasmBytes: assets.wasmBytes,
        });
        signMs = Math.max(1, Math.round(performance.now() - t0));
        if (seq !== recomputeSeq) return;

        const bucketJson = JSON.stringify({ jws }, null, 2) + "\n";
        let publishedLocal = false;
        try {
          if (typeof localStorage !== "undefined") {
            localStorage.setItem(`shc2-demo-bucket:${prefix}`, bucketJson);
            publishedLocal = true;
          }
        } catch {
          publishedLocal = false;
        }
        bucket = { prefix, hashHex, payload: bucketPayload, bucketJson, publishedLocal };
        cardBytes = packAuthHashCheck({ iss: DEMO_ISSUER, salt: state.modeESalt, inner: innerBody });
      } else {
        // Mode D: Inline ML-DSA-65 Signature
        const t0 = performance.now();
        cardBytes = await signCardInlineBrowser({
          card: innerBody,
          privateKey: assets.privKeyBytes,
          keyRef: { kind: "iss-kid", iss: DEMO_ISSUER, kidPrefix: assets.kidPrefix },
          wasmBytes: assets.wasmBytes,
        });
        signMs = Math.max(1, Math.round(performance.now() - t0));
        if (seq !== recomputeSeq) return;
      }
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
  const viewerHref = isLinkOnly
    ? toLinkText(cardBytes, "../view/#")
    : `../view/#${SCHEME}${digits}`;

  state.output = {
    cardBytes,
    innerBody,
    authBytes,
    codecRefBytes,
    shlinkBytes,
    payloadBytes,
    checkBytes,
    origFhirBytes: built.origFhirBytes,
    preparedJsonBytes: built.preparedJsonBytes,
    prepareStats: built.prepareStats,
    compressionLabel: built.compressionLabel,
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
  const customOpt = `<option value="${CUSTOM_ID}"${state.presetId === CUSTOM_ID ? " selected" : ""}>Custom FHIR R4/R5 JSON (paste any Bundle)</option>`;

  const cycleOpts = DOMAIN_PRESETS.filter((d) => d.group === "cycle-log")
    .map(
      (d) =>
        `<option value="${esc(d.id)}"${state.presetId === d.id ? " selected" : ""}>${esc(d.codecName)}/${esc(d.sampleName)} — ${esc(d.title)}</option>`,
    )
    .join("");

  const extOpts = DOMAIN_PRESETS.filter((d) => d.group === "extension")
    .map(
      (d) =>
        `<option value="${esc(d.id)}"${state.presetId === d.id ? " selected" : ""}>${esc(d.codecName)}/${esc(d.sampleName)} — ${esc(d.title)}</option>`,
    )
    .join("");

  return `<optgroup label="Codec #1 (fhir-generic — R4/R5 + SHLink)">${genericOpts}${customOpt}</optgroup>` +
    `<optgroup label="Codec #2 (cycle-log)">${cycleOpts}</optgroup>` +
    `<optgroup label="SHA-256 Extensions (Domain Codecs)">${extOpts}</optgroup>`;
}

function shlTargetOptionsHtml(): string {
  return SHL_TARGETS.map(
    (t) => `<option value="${esc(t.id)}"${state.shlTargetId === t.id ? " selected" : ""}>${esc(t.title)}</option>`,
  ).join("");
}

function mountShell(): void {
  app.innerHTML = `<div class="pagehead">
  <h1 tabindex="-1">Card Composer</h1>
  <p class="lede">Zero-server interactive SMART Health Cards Lab composer. Pick any Codec #1 (<code>fhir-generic</code>), Codec #2 (<code>cycle-log</code>), or SHA-256 domain card—or paste your own FHIR R4/R5 Bundle—attach a <code>1A</code> Embedded SMART Health Link, and sign it live in your browser with FIPS 204 <code>ML-DSA-65</code>.</p>
</div>

<div class="compose-grid">
  <div class="compose-controls">
    <!-- Card 1: Payload & Codec -->
    <section class="control-card" aria-labelledby="step1-h">
      <div class="control-card-head">
        <h2 id="step1-h"><span class="step-num">1</span>Payload &amp; Codec</h2>
        <span id="compression-tag"></span>
      </div>
      <label class="field-label" for="preset-select">Preset or custom FHIR Bundle</label>
      <select id="preset-select">${presetOptionsHtml()}</select>
      <p class="preset-desc" id="preset-desc"></p>

      <div id="codec1-controls">
        <label class="check-row" id="rewrite-toggle-wrap">
          <input type="checkbox" id="rewrite-toggle" checked>
          <span class="check-row-text">
            <strong>Rewrite internal URLs &amp; IDs to <code>resource:#</code> (default ON)</strong>
            <small>Unchecking sets <code>preserveIds: true</code> to keep original <code>fullUrl</code>, <code>resource.id</code>, and references.</small>
          </span>
        </label>
        <div class="metrics-pills" id="prepare-metrics"></div>
        <div class="mode-strip" id="reset-preset-wrap" hidden>
          <span class="note">Edited locally — encoding live via browser raw UTF-8 (<code>flags |= 0x04</code>).</span>
          <button type="button" class="small" id="reset-preset-btn">Reset to preset (Zstd-19)</button>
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

    <!-- Card 2: 1A Embedded SMART Health Link -->
    <section class="control-card" aria-labelledby="step2-h">
      <div class="control-card-head">
        <h2 id="step2-h"><span class="step-num">2</span><code>1A</code> Embedded SMART Health Link</h2>
        <span class="tag">Static Demo Data</span>
      </div>
      <div id="shl-codec1-wrap">
        <div class="seg-group" role="radiogroup" aria-label="Embedded SMART Health Link mode">
          <button type="button" class="seg-btn" data-shl-mode="off">Off</button>
          <button type="button" class="seg-btn" data-shl-mode="hybrid">Hybrid (Inline + SHLink)</button>
          <button type="button" class="seg-btn" data-shl-mode="shlink-only">SHLink-only (No Bundle)</button>
        </div>
        <div class="shl-fields" id="shl-fields" hidden>
          <div>
            <label class="field-label" for="shl-target-select">Encrypted static <code>demo-shl/*.jwe</code> record</label>
            <select id="shl-target-select">${shlTargetOptionsHtml()}</select>
          </div>
          <div>
            <label class="field-label" for="shl-label-input">SHLink label (optional, max 128 bytes)</label>
            <input type="text" id="shl-label-input" maxlength="128" placeholder="Linked full health record">
          </div>
          <p class="shl-wire-note" id="shl-wire-note"></p>
        </div>
        <p class="note" id="shl-off-note" style="margin:0;">Attach a real static <code>AES-256-GCM</code> encrypted SMART Health Link (<code>demo-shl/*.jwe</code> carrying Mode D <code>application/shc2</code>) alongside your offline FHIR preview (<strong>Hybrid</strong>) or with zero inline PHI (<strong>SHLink-only</strong>).</p>
      </div>
      <div id="shl-domain-note" class="domain-shl-note" hidden>
        Pre-encoded domain codec presets carry their own binary payload. To attach or edit a live <code>1A</code> Embedded SMART Health Link, choose any <strong>Codec #1 (<code>fhir-generic</code>)</strong> preset or <strong>Custom FHIR JSON</strong> above.
      </div>
    </section>

    <!-- Card 3: Post-Quantum Authentication -->
    <section class="control-card" aria-labelledby="step3-h">
      <div class="control-card-head">
        <h2 id="step3-h"><span class="step-num">3</span>Post-Quantum Authentication</h2>
        <span class="tag">Live Browser FIPS 204 ML-DSA-65</span>
      </div>

      <div class="auth-radios" role="radiogroup" aria-label="Post-quantum authentication mode">
        <label class="auth-card" data-auth-card="A">
          <input type="radio" name="auth-mode" value="A" checked>
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">A · Unsigned</span>
              <span class="auth-card-cost">+0 B auth · 2 B check</span>
            </span>
            <p class="auth-card-desc">Patient-reported or unverified card with standard 2-byte SHA-256 truncation check.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="E">
          <input type="radio" name="auth-mode" value="E">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">E · Online ML-DSA-65 Hash Bucket</span>
              <span class="auth-card-cost">+~44 B envelope</span>
            </span>
            <p class="auth-card-desc">Salted card hash published into a k-anonymous <code>.well-known/shc2-hashes/&lt;4-hex&gt;.json</code> bucket signed live with <code>ML-DSA-65</code> — fits easily in QR with instant revocation.</p>
          </span>
        </label>

        <label class="auth-card" data-auth-card="D">
          <input type="radio" name="auth-mode" value="D">
          <span class="auth-card-body">
            <span class="auth-card-top">
              <span class="auth-card-title">D · Inline ML-DSA-65 Signature</span>
              <span class="auth-card-cost">+3,350 B signature</span>
            </span>
            <p class="auth-card-desc">Air-gapped 3,309-byte FIPS 204 <code>ML-DSA-65</code> signature embedded directly inside the card. Exceeds Version 40 QR — uses <code>shc2:/b/</code> link form and verifies offline before WASM decode.</p>
          </span>
        </label>
      </div>

      <div id="signing-error" class="inline-error" role="alert" hidden></div>

      <div class="mode-e-box" id="mode-e-box" hidden>
        <label class="check-row revoke-row" id="revoke-row">
          <input type="checkbox" id="revoke-toggle">
          <span class="check-row-text">
            <strong>Revoke this card in bucket</strong>
            <small>Moves your salted hash from <code>hashes[]</code> → <code>revoked[]</code> and re-signs the bucket <strong>without changing a single byte of the QR code</strong>.</small>
          </span>
        </label>
        <div class="bucket-actions" id="bucket-actions"></div>
        <details id="bucket-details">
          <summary id="bucket-summary">Inspect signed static CDN bucket file</summary>
          <div id="bucket-content"></div>
        </details>
      </div>

      <div class="pq-budget" id="pq-budget"></div>
    </section>
  </div>

  <!-- Right Column (Sticky): Live Card & QR Output -->
  <aside class="compose-output" aria-label="Live composed card preview">
    <div class="preview-card" id="preview-panel"></div>
  </aside>
</div>`;

  // Initialize input values
  (document.getElementById("json-editor") as HTMLTextAreaElement).value = state.jsonText;
  (document.getElementById("shl-label-input") as HTMLInputElement).value = state.shlLabel;
  bindEvents();
}

function renderDynamicRegions(): void {
  const gen = findGenericPreset(state.presetId);
  const dom = findDomainPreset(state.presetId);
  const out = state.output;

  // 1. Payload & Codec card dynamic elements
  const compTag = document.getElementById("compression-tag")!;
  if (dom) {
    compTag.innerHTML = `<span class="tag tag-domain">${esc(dom.codecLabel)}</span>`;
  } else if (gen?.shlinkOnly || (isCodec1Mode() && state.shlMode === "shlink-only")) {
    compTag.innerHTML = `<span class="tag tag-zstd">Codec #1 · Bit-Packed 1A SHLink</span>`;
  } else if (gen && !state.jsonDirty) {
    compTag.innerHTML = `<span class="tag tag-zstd">Codec #1 · Zstd-19 + 112K Dict</span>`;
  } else {
    compTag.innerHTML = `<span class="tag tag-raw">Codec #1 · Live Browser Raw UTF-8</span>`;
  }

  const descEl = document.getElementById("preset-desc")!;
  if (dom) {
    descEl.textContent = `${dom.subtitle} (${countFmt.format(dom.fhirBytes)} B FHIR Bundle pre-encoded).`;
  } else if (gen) {
    descEl.textContent = gen.subtitle;
  } else {
    descEl.textContent = "Paste or edit any FHIR R4, R4B, or R5 Bundle JSON below. Deep resource:# rewriting and Codec #1 wire framing run live in your browser.";
  }

  const codec1Controls = document.getElementById("codec1-controls")!;
  const isShlOnlyPreset = Boolean(gen?.shlinkOnly);
  codec1Controls.hidden = Boolean(dom) || isShlOnlyPreset;

  const rewriteToggle = document.getElementById("rewrite-toggle") as HTMLInputElement;
  rewriteToggle.checked = !state.preserveIds;

  const resetWrap = document.getElementById("reset-preset-wrap")!;
  resetWrap.hidden = !(gen && !gen.shlinkOnly && state.jsonDirty);

  const jsonErrEl = document.getElementById("json-error")!;
  if (state.jsonError) {
    jsonErrEl.textContent = state.jsonError;
    jsonErrEl.hidden = false;
  } else {
    jsonErrEl.hidden = true;
  }

  // Live prepareBundle metrics pills
  const metricsEl = document.getElementById("prepare-metrics")!;
  if (!codec1Controls.hidden && out && !state.jsonError) {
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
    pills.push(`<span class="metric-pill${savedClass}">Bytes saved <strong>${st.savedBytes > 0 ? `-${countFmt.format(st.savedBytes)} B` : "0 B"}${esc(zstdExtra)}</strong></span>`);
    metricsEl.innerHTML = pills.join("");
  } else {
    metricsEl.innerHTML = "";
  }

  // 2. 1A SHLink section
  const shlCodec1Wrap = document.getElementById("shl-codec1-wrap")!;
  const shlDomainNote = document.getElementById("shl-domain-note")!;
  shlCodec1Wrap.hidden = Boolean(dom);
  shlDomainNote.hidden = !dom;

  const effectiveShlMode: ShlMode = isShlOnlyPreset ? "shlink-only" : state.shlMode;
  document.querySelectorAll<HTMLButtonElement>("[data-shl-mode]").forEach((btn) => {
    const m = btn.dataset.shlMode as ShlMode;
    btn.classList.toggle("is-active", m === effectiveShlMode);
    btn.setAttribute("aria-checked", m === effectiveShlMode ? "true" : "false");
    btn.disabled = isShlOnlyPreset && m !== "shlink-only";
  });

  const shlFields = document.getElementById("shl-fields")!;
  const shlOffNote = document.getElementById("shl-off-note")!;
  shlFields.hidden = effectiveShlMode === "off";
  shlOffNote.hidden = effectiveShlMode !== "off";

  const shlWireNote = document.getElementById("shl-wire-note")!;
  if (effectiveShlMode !== "off" && out) {
    const t = findShlTarget(state.shlTargetId);
    shlWireNote.textContent = `Bit-packed 1A SHLink: ${countFmt.format(out.shlinkBytes)} B · AES-256-GCM · flag "${t.flag}" · ${t.url.replace(/^https:\/\//, "")}`;
  } else {
    shlWireNote.textContent = "";
  }

  // 3. Auth section
  document.querySelectorAll<HTMLElement>("[data-auth-card]").forEach((card) => {
    const mode = card.dataset.authCard as AuthMode;
    card.classList.toggle("is-selected", mode === state.authMode);
    const radio = card.querySelector<HTMLInputElement>('input[type="radio"]');
    if (radio) radio.checked = mode === state.authMode;
  });

  const signErrEl = document.getElementById("signing-error")!;
  if (state.signingError) {
    signErrEl.textContent = state.signingError;
    signErrEl.hidden = false;
  } else {
    signErrEl.hidden = true;
  }

  const modeEBox = document.getElementById("mode-e-box")!;
  modeEBox.hidden = state.authMode !== "E";
  const revokeToggle = document.getElementById("revoke-toggle") as HTMLInputElement;
  revokeToggle.checked = state.modeERevoked;
  document.getElementById("revoke-row")!.classList.toggle("is-revoked", state.modeERevoked);

  if (state.authMode === "E" && out?.bucket) {
    const b = out.bucket;
    const statusText = state.modeERevoked
      ? `Revoked in localStorage (shc2-demo-bucket:${b.prefix})`
      : b.publishedLocal
        ? `Published to localStorage (shc2-demo-bucket:${b.prefix})`
        : `Signed bucket ready (.well-known/shc2-hashes/${b.prefix}.json)`;
    document.getElementById("bucket-actions")!.innerHTML =
      `<span class="bucket-status-chip${state.modeERevoked ? " is-revoked" : ""}">${esc(statusText)}</span>` +
      `<button type="button" class="small" id="download-bucket-btn">Download ${esc(b.prefix)}.json</button>` +
      `<button type="button" class="small" id="new-salt-btn">New 16 B salt</button>`;

    document.getElementById("bucket-summary")!.textContent =
      `Inspect static CDN file: .well-known/shc2-hashes/${b.prefix}.json (${countFmt.format(b.bucketJson.length)} B signed JWS)`;
    document.getElementById("bucket-content")!.innerHTML =
      `<p class="note" style="margin:0 0 0.4rem;">Decoded bucket payload (<code>${b.payload.hashes.length}</code> active hashes${b.payload.revoked?.length ? `, <code>${b.payload.revoked.length}</code> revoked` : ""}, signed by <code>kid=${esc(DEMO_ISSUER_KID.slice(0, 14))}…</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(JSON.stringify(b.payload, null, 2))}</code></pre>` +
      `<p class="note" style="margin:0.5rem 0 0.4rem;">Exact static CDN JSON file (<code>.well-known/shc2-hashes/${esc(b.prefix)}.json</code>):</p>` +
      `<pre class="bucket-pre"><code>${esc(b.bucketJson)}</code></pre>`;
  }

  // PQ Budget Comparison Footnote
  const pqEl = document.getElementById("pq-budget")!;
  if (out) {
    const qrPrefix = siteRoot() + "#" + SCHEME;
    const issLen = utf8.encode(DEMO_ISSUER).length;
    const modeEOverhead = 3 + 1 + issLen + 16; // 41 B for lab.smarthealth.cards
    const modeDOverhead = 4 + (2 + issLen + 8) + 1 + 2 + 3309; // 3347 B for ML-DSA-65 (includes 1 B bind_kind)
    const innerLen = out.innerBody.length;

    const fmtBudget = (totalBytes: number): string => {
      const v = qrVersionForCardBytes(totalBytes, qrPrefix, "L");
      return v !== null ? `${countFmt.format(totalBytes)} B · V${v}-L` : `${countFmt.format(totalBytes)} B · >V40 (Link)`;
    };

    const rows = [
      { key: "A", name: "Unsigned (Mode A)", val: fmtBudget(innerLen + 2) },
      { key: "E", name: `Mode E (+${modeEOverhead} B)`, val: fmtBudget(innerLen + modeEOverhead + 2) },
      { key: "R3", name: "Round-3 Compact PQ (~+180 B)", val: fmtBudget(innerLen + 180 + 2) },
      { key: "D", name: `Inline ML-DSA-65 (+${countFmt.format(modeDOverhead)} B)`, val: fmtBudget(innerLen + modeDOverhead + 2) },
    ];
    pqEl.innerHTML =
      `<p class="pq-budget-title">PQ Budget Comparison (this card's ${countFmt.format(innerLen)} B inner payload)</p>` +
      `<div class="pq-budget-grid">${rows
        .map(
          (r) =>
            `<div class="pq-row${r.key === state.authMode ? " is-current" : ""}"><span class="pq-row-name">${esc(r.name)}</span><span class="pq-row-val">${esc(r.val)}</span></div>`,
        )
        .join("")}</div>`;
  } else {
    pqEl.innerHTML = "";
  }

  renderPreviewOnly();
}

function renderPreviewOnly(): void {
  const panel = document.getElementById("preview-panel")!;
  const out = state.output;

  if (!out) {
    panel.innerHTML = `<div class="preview-head"><h2>Live Card &amp; QR Output</h2></div><p class="note">Fix any JSON syntax error on the left to compose a live card.</p>`;
    return;
  }

  // Signing status badge
  let badgeClass = "";
  let badgeText = "Unsigned card · patient-reported";
  if (state.signingBusy) {
    badgeClass = " is-busy";
    badgeText = "Signing with ml-dsa-65-demo-signer.wasm…";
  } else if (state.authMode === "E") {
    badgeClass = state.modeERevoked ? " is-revoked" : " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = state.modeERevoked
      ? `Revoked bucket signed (27 KB WASM${msPart})`
      : `Signed with 27 KB ml-dsa-65-demo-signer.wasm${msPart}`;
  } else if (state.authMode === "D") {
    badgeClass = " is-signed";
    const msPart = out.signMs !== null ? ` in ${out.signMs} ms` : "";
    badgeText = `Signed with 27 KB ml-dsa-65-demo-signer.wasm${msPart}`;
  }

  // QR or >V40 Link Form Box
  const qrHtml = out.qr
    ? `<div class="qr-stage">
        <div class="qr" role="img" aria-label="QR code version ${out.qr.version} holding ${countFmt.format(out.cardBytes.length)} bytes">${qrToSvg(out.qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
        <p class="qr-caption">Version ${out.qr.version}-L · ${out.qr.size}×${out.qr.size} modules · ${countFmt.format(out.digits.length)} digits</p>
      </div>`
    : `<div class="qr-stage">
        <div class="qr-link-only">
          <span class="qr-link-only-badge">${state.authMode === "D" ? "Mode D · Inline ML-DSA-65 (3,309 B sig)" : "Exceeds QR Capacity"}</span>
          <h3>Exceeds Version 40 QR — uses <code>shc2:/b/</code> link form</h3>
          <p>This card is <strong>${countFmt.format(out.cardBytes.length)} bytes</strong> (${countFmt.format(out.linkText.length)} link chars), above the ~2,900-byte Version 40-L QR limit with a viewer URL prefix. Share via <code>shc2:/b/</code> hyperlink, NFC tap, or messaging—the Viewer verifies <code>ML-DSA-65</code> 100% offline before WASM decode.</p>
        </div>
      </div>`;

  // KPI Tiles
  const qrVal = out.qrL !== null ? `V${out.qrL}-L` : "Link Form";
  const qrSub =
    out.qrL !== null
      ? out.qrM !== null
        ? `V${out.qrM}-M · fits QR`
        : `>V40 at EC-M`
      : `shc2:/b/ (${countFmt.format(out.linkText.length)} ch)`;

  let ratioVal = "Zero PHI";
  let ratioSub = "Pointer-only SHLink";
  if (out.origFhirBytes > 0) {
    const ratio = out.origFhirBytes / out.cardBytes.length;
    ratioVal = ratio >= 10 ? `${ratio.toFixed(0)}×` : `${ratio.toFixed(1)}×`;
    ratioSub = `vs ${countFmt.format(out.origFhirBytes)} B FHIR`;
  }

  // Stacked Horizontal Byte Breakdown Bar
  const total = out.cardBytes.length;
  const segments = [
    { key: "auth", cls: "seg-auth", label: "Auth Envelope", bytes: out.authBytes },
    { key: "codec", cls: "seg-codec", label: "Codec Ref", bytes: out.codecRefBytes },
    { key: "shlink", cls: "seg-shlink", label: "1A SHLink", bytes: out.shlinkBytes },
    { key: "payload", cls: "seg-payload", label: "Payload", bytes: out.payloadBytes },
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
  const revokeToggle = document.getElementById("revoke-toggle") as HTMLInputElement;

  presetSelect.addEventListener("change", () => {
    state.presetId = presetSelect.value;
    state.jsonDirty = false;
    state.jsonError = null;
    const gen = findGenericPreset(state.presetId);
    if (gen) {
      state.jsonText = gen.rawJson;
      jsonEditor.value = gen.rawJson;
      if (gen.shlinkOnly) {
        state.shlMode = "shlink-only";
      } else if (state.shlMode === "shlink-only") {
        state.shlMode = "off";
      }
      jsonDetails.open = false;
    } else if (state.presetId === CUSTOM_ID) {
      state.jsonText = CUSTOM_STARTER_JSON;
      jsonEditor.value = CUSTOM_STARTER_JSON;
      state.jsonDirty = true;
      if (state.shlMode === "shlink-only") state.shlMode = "off";
      jsonDetails.open = true;
    }
    void recompute();
  });

  rewriteToggle.addEventListener("change", () => {
    state.preserveIds = !rewriteToggle.checked;
    void recompute();
  });

  jsonEditor.addEventListener("input", () => {
    state.jsonText = jsonEditor.value;
    const gen = findGenericPreset(state.presetId);
    state.jsonDirty = !gen || state.jsonText !== gen.rawJson;
    clearTimeout(jsonDebounceTimer);
    jsonDebounceTimer = window.setTimeout(() => void recompute(), 120);
  });

  resetPresetBtn.addEventListener("click", () => {
    const gen = findGenericPreset(state.presetId);
    if (!gen) return;
    state.jsonText = gen.rawJson;
    jsonEditor.value = gen.rawJson;
    state.jsonDirty = false;
    state.jsonError = null;
    void recompute();
  });

  shlTargetSelect.addEventListener("change", () => {
    state.shlTargetId = shlTargetSelect.value;
    const t = findShlTarget(state.shlTargetId);
    state.shlLabel = t.label;
    shlLabelInput.value = t.label;
    void recompute();
  });

  shlLabelInput.addEventListener("input", () => {
    state.shlLabel = shlLabelInput.value;
    clearTimeout(jsonDebounceTimer);
    jsonDebounceTimer = window.setTimeout(() => void recompute(), 80);
  });

  revokeToggle.addEventListener("change", () => {
    state.modeERevoked = revokeToggle.checked;
    void recompute();
  });

  document.addEventListener("change", (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.name === "auth-mode") {
      state.authMode = t.value as AuthMode;
      void recompute();
    }
  });

  document.addEventListener("click", async (ev) => {
    const el = ev.target as Element;

    const segBtn = el.closest<HTMLButtonElement>("[data-shl-mode]");
    if (segBtn && !segBtn.disabled) {
      const mode = segBtn.dataset.shlMode as ShlMode;
      if (state.shlMode !== mode) {
        state.shlMode = mode;
        void recompute();
      }
      return;
    }

    if (el.closest("#new-salt-btn")) {
      state.modeESalt = crypto.getRandomValues(new Uint8Array(16));
      void recompute();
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

/* ---------- Boot ---------- */

mountShell();
void recompute();
