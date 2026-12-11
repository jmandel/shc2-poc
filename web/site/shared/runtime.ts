// Browser-side helpers shared by import/, lab/, and explain/: on-demand SHA-256-verified WASM
// loaders for the unified Merkle v1 WASMs (`shc2-merkle-encode.wasm` + `shc2-merkle-decode.wasm`),
// feature checks and HTML escaping.

import { asBufferSource, hexToBytes } from "../../../src/encoding.ts";
import { MERKLE_CODEC_ID } from "../../../src/card.ts";
import { MerkleObjectFetcher } from "../../../src/merkle-store.ts";
import { encodeMerkleCard, MerkleWasmEncoder } from "../../../src/merkle-wasm.ts";
import {
  fetchVerifiedWasm,
  MERKLE_DECODE_WASM_LOCAL_PATH,
  MERKLE_ENCODE_WASM_LOCAL_PATH,
  WasmModuleCache,
  type VerifiedWasmSource,
} from "../../../src/wasm-loader.ts";
import type { CycleLog } from "../../../codecs/cycle-log/model-lib.ts";
import { stringifyCardContents } from "../../../codecs/cycle-log/to-bundle.ts";
import { compile, type CallResult } from "./codec.ts";
import cycleLogData from "../../generated/cycle-log-data.json" with { type: "json" };
export { esc } from "./html.ts";

const CODEC_SHA256_HEX: string = cycleLogData.codecSha256Hex;
const TOOLS_SHA256_HEX: string = cycleLogData.toolsSha256Hex;
export const CYCLE_LOG_MANIFEST_HASH: string =
  (cycleLogData as { manifestHash?: string }).manifestHash ?? "";

let sharedCycleLogFetcher: MerkleObjectFetcher | null = null;
function getCycleLogFetcher(): MerkleObjectFetcher {
  if (!sharedCycleLogFetcher) {
    const isHttp = typeof location !== "undefined" && /^https?:/.test(location.href);
    const mirrors = isHttp
      ? [
          new URL("../../../.well-known/shc2-packs", location.href).href.replace(/\/+$/, ""),
          new URL("../../../packs", location.href).href.replace(/\/+$/, ""),
        ]
      : ["https://lab.smarthealth.cards/.well-known/shc2-packs", "https://lab.smarthealth.cards/packs"];
    sharedCycleLogFetcher = new MerkleObjectFetcher({
      mirrors,
      enableBrowserCache: isHttp,
      localDir: isHttp ? undefined : "web/generated/packs/objects",
    });
  }
  return sharedCycleLogFetcher;
}

const encoderByMod = new WeakMap<WebAssembly.Module, Promise<MerkleWasmEncoder>>();

/** Encodes a `CycleLog` draft via unified `shc2-merkle-encode.wasm` + `cycle-log` MKV1 pack. */
export async function encodeCard(mod: WebAssembly.Module, draft: CycleLog): Promise<CallResult> {
  const t0 = performance.now();
  try {
    let encPromise = encoderByMod.get(mod);
    if (!encPromise) {
      encPromise = MerkleWasmEncoder.create({ module: mod });
      encoderByMod.set(mod, encPromise);
    }
    const encoder = await encPromise;
    const doc = JSON.parse(stringifyCardContents(draft));
    const res = await encodeMerkleCard(doc, CYCLE_LOG_MANIFEST_HASH || null, getCycleLogFetcher(), {
      encoder,
    });
    return {
      status: 0,
      statusName: "OK",
      bytes: res.bytes,
      text: "",
      ms: performance.now() - t0,
    };
  } catch (e) {
    return {
      status: 1,
      statusName: "MALFORMED",
      bytes: new Uint8Array(0),
      text: (e as Error).message,
      ms: performance.now() - t0,
    };
  }
}

/** Extracts the minified FHIR R4 `Bundle` JSON string from a decoded `{ "bundle": ... }` card-contents envelope. */
export function unwrapDecodedBundleText(decodedEnvelopeJson: string): string {
  const parsed = JSON.parse(decodedEnvelopeJson) as { bundle?: unknown };
  return parsed.bundle ? JSON.stringify(parsed.bundle) : decodedEnvelopeJson;
}

export { CODEC_SHA256_HEX, TOOLS_SHA256_HEX };
export const CODEC_SHA256: Uint8Array = hexToBytes(CODEC_SHA256_HEX);
export const CYCLE_LOG_REF = { id: MERKLE_CODEC_ID };

/** Relative URLs from /codecs/cycle-log/{import,lab,explain}/ to the unified Merkle v1 WASMs. */
export const CODEC_WASM_URL = "../../../wasm/shc2-merkle-encode.wasm";
export const TOOLS_WASM_URL = "../../../wasm/shc2-merkle-decode.wasm";

const CODEC_SOURCE: VerifiedWasmSource = {
  url: CODEC_WASM_URL,
  sha256: CODEC_SHA256_HEX,
  label: "shc2-merkle-encode.wasm",
  localPath: MERKLE_ENCODE_WASM_LOCAL_PATH,
  auditMode: "merkle",
};

const TOOLS_SOURCE: VerifiedWasmSource = {
  url: TOOLS_WASM_URL,
  sha256: TOOLS_SHA256_HEX,
  label: "shc2-merkle-decode.wasm",
  localPath: MERKLE_DECODE_WASM_LOCAL_PATH,
  auditMode: "merkle",
};

export interface CodecModule {
  codec: WebAssembly.Module;
  codecBytes: number;
  codecImports: number;
}
export interface ToolsModule {
  tools: WebAssembly.Module;
  toolsBytes: number;
}
export interface Modules extends CodecModule, ToolsModule {}

const wasmCache = new WasmModuleCache();

/** Clears cached WASM modules (for tests). */
export function clearRuntimeCache(): void {
  wasmCache.clear();
}

/** Lazily fetches, SHA-256 verifies, compiles and caches `shc2-merkle-encode.wasm`. */
export async function loadCodec(fetchFn?: typeof fetch): Promise<CodecModule> {
  if (fetchFn) {
    const cb = await fetchVerifiedWasm(CODEC_SOURCE, fetchFn);
    const codec = await compile(cb);
    return { codec, codecBytes: cb.length, codecImports: WebAssembly.Module.imports(codec).length };
  }
  const [cb, codec] = await Promise.all([
    wasmCache.getBytes(CODEC_SOURCE),
    wasmCache.getModule(CODEC_SOURCE),
  ]);
  return { codec, codecBytes: cb.length, codecImports: WebAssembly.Module.imports(codec).length };
}

/** Lazily fetches, SHA-256 verifies, compiles and caches `shc2-merkle-decode.wasm`. */
export async function loadTools(fetchFn?: typeof fetch): Promise<ToolsModule> {
  if (fetchFn) {
    const tb = await fetchVerifiedWasm(TOOLS_SOURCE, fetchFn);
    const tools = await compile(tb);
    return { tools, toolsBytes: tb.length };
  }
  const [tb, tools] = await Promise.all([
    wasmCache.getBytes(TOOLS_SOURCE),
    wasmCache.getModule(TOOLS_SOURCE),
  ]);
  return { tools, toolsBytes: tb.length };
}

/** Lazily fetches and compiles both `shc2-merkle-encode.wasm` and `shc2-merkle-decode.wasm` in parallel. */
export async function loadModules(fetchFn?: typeof fetch): Promise<Modules> {
  const [c, t] = await Promise.all([loadCodec(fetchFn), loadTools(fetchFn)]);
  return { ...c, ...t };
}

/** One line naming what the browser lacks, or null. */
export function missingFeatures(): string | null {
  const missing: string[] = [];
  if (typeof WebAssembly !== "object" || typeof WebAssembly.instantiate !== "function") missing.push("WebAssembly");
  if (typeof CompressionStream !== "function") missing.push("CompressionStream");
  if (typeof DecompressionStream !== "function") missing.push("DecompressionStream");
  return missing.length ? `This page needs ${missing.join(", ")}, which this browser does not provide.` : null;
}

export const num = new Intl.NumberFormat("en-US");

/** Raw DEFLATE (no zlib or gzip header) with the browser's CompressionStream, default level. */
export async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([asBufferSource(bytes)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export { REPO } from "../nav.ts";
