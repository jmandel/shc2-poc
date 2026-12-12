// Shared Bun/Node local Merkle v1 runtime helper for build scripts and tests.
// Loads the single unified `shc2-merkle-encode.wasm` + `shc2-merkle-decode.wasm`
// and serves immutable `MKV1` objects directly from `web/generated/packs/objects/`.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MERKLE_CODEC_ID, pack, parse } from "./card.ts";
import { hex } from "./encoding.ts";
import { sha256Sync } from "./sha256.ts";
import { MerkleObjectFetcher } from "./merkle-store.ts";
import {
  decodeMerkleCard,
  encodeMerkleCard,
  MerkleWasmDecoder,
  MerkleWasmEncoder,
  type DecodedMerkleCardResult,
  type EncodedMerkleCardResult,
  type MerkleHashMode,
} from "./merkle-wasm.ts";
import type { PreparePolicy } from "./prepare.ts";
import {
  MERKLE_DECODE_WASM_LOCAL_PATH,
  MERKLE_ENCODE_WASM_LOCAL_PATH,
} from "./wasm-loader.ts";

export const REPO_ROOT = join(import.meta.dir, "..");

export interface LocalMerkleManifestsIndex {
  a0_baseline: string;
  manifests: Record<string, string>;
  aliases?: Record<string, number>;
  overlays?: Record<string, { bytes?: number; objects?: Record<string, string> }>;
  /** Per manifest key: concepts in the Pack's vocabulary pieces, and the code systems that hold them. */
  vocab?: Record<string, { codes: number; systems: number }>;
}

export interface LocalMerkleRuntime {
  decodeWasmBytes: Uint8Array;
  decodeWasmSha256: string;
  encodeWasmBytes: Uint8Array;
  encodeWasmSha256: string;
  decoder: MerkleWasmDecoder;
  encoder: MerkleWasmEncoder;
  fetcher: MerkleObjectFetcher;
  packsDir: string;
  objectsDir: string;
  a0BaselineHash: string;
  manifests: Record<string, string>;
  aliases: Record<string, number>;
  aliasMap: Map<number, string>;
  manifestHashForDomain: (domainName: string | null | undefined) => string | null;
}

/** Map site/codec slugs (`ips-full`, `ips-eu`, `fhir-generic`, `a0-baseline`) to `manifests.json` keys. */
export function domainToManifestKey(domainName: string | null | undefined): string | null {
  if (!domainName || domainName === "fhir-generic" || domainName === "a0-baseline" || domainName === "a0_baseline") {
    return null;
  }
  if (domainName === "ips-full") return "ips";
  if (domainName === "ips-eu") return "ips_eu";
  return domainName;
}

let cachedRuntimePromise: Promise<LocalMerkleRuntime> | null = null;

export function getLocalMerkleRuntime(root: string = REPO_ROOT): Promise<LocalMerkleRuntime> {
  if (root === REPO_ROOT && cachedRuntimePromise) return cachedRuntimePromise;

  const init = (async (): Promise<LocalMerkleRuntime> => {
    const decodePath = join(root, MERKLE_DECODE_WASM_LOCAL_PATH);
    const encodePath = join(root, MERKLE_ENCODE_WASM_LOCAL_PATH);
    if (!existsSync(decodePath) || !existsSync(encodePath)) {
      throw new Error(
        `Missing unified Merkle v1 WASMs under ${join(root, "web/generated/wasm")}. Run \`bash tools/build-wasm.sh\` first.`,
      );
    }

    const packsDir = join(root, "web/generated/packs");
    const manifestsPath = join(packsDir, "manifests.json");
    const objectsDir = join(packsDir, "objects");
    if (!existsSync(manifestsPath) || !existsSync(objectsDir)) {
      throw new Error(
        `Missing local MKV1 pack store under ${packsDir}. Run \`bun tools/gen-site-data.ts\` or \`build_packs\` first.`,
      );
    }

    const decodeWasmBytes = new Uint8Array(readFileSync(decodePath));
    const encodeWasmBytes = new Uint8Array(readFileSync(encodePath));
    const decodeWasmSha256 = hex(sha256Sync(decodeWasmBytes));
    const encodeWasmSha256 = hex(sha256Sync(encodeWasmBytes));

    const index = JSON.parse(readFileSync(manifestsPath, "utf8")) as LocalMerkleManifestsIndex;
    const manifests = index.manifests ?? {};
    const a0BaselineHash = index.a0_baseline ?? manifests.a0_baseline ?? "";
    if (!a0BaselineHash) {
      throw new Error(`Missing a0_baseline hash in ${manifestsPath}`);
    }
    const aliases = index.aliases ?? {};
    const aliasMap = new Map<number, string>();
    for (const [key, aliasNum] of Object.entries(aliases)) {
      const hash = manifests[key];
      if (typeof aliasNum === "number" && hash) {
        aliasMap.set(aliasNum, hash);
      }
    }

    const [decoder, encoder] = await Promise.all([
      MerkleWasmDecoder.create({ wasmBytes: decodeWasmBytes }),
      MerkleWasmEncoder.create({ wasmBytes: encodeWasmBytes }),
    ]);

    const fetcher = new MerkleObjectFetcher({
      mirrors: ["https://local.shc2.test/packs"],
      fetchFn: async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const m = /([0-9a-f]{64})\.bin(?:\?|$)/i.exec(url);
        if (!m) return new Response("not found", { status: 404 });
        const filePath = join(objectsDir, `${m[1]!.toLowerCase()}.bin`);
        if (!existsSync(filePath)) return new Response("not found", { status: 404 });
        return new Response(new Uint8Array(readFileSync(filePath)), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      },
    });

    const manifestHashForDomain = (domainName: string | null | undefined): string | null => {
      const key = domainToManifestKey(domainName);
      if (!key) return null;
      const hash = manifests[key];
      if (!hash) {
        throw new Error(`Unknown Merkle v1 domain manifest: ${domainName} (key=${key})`);
      }
      return hash;
    };

    return {
      decodeWasmBytes,
      decodeWasmSha256,
      encodeWasmBytes,
      encodeWasmSha256,
      decoder,
      encoder,
      fetcher,
      packsDir,
      objectsDir,
      a0BaselineHash,
      manifests,
      aliases,
      aliasMap,
      manifestHashForDomain,
    };
  })();

  if (root === REPO_ROOT) {
    cachedRuntimePromise = init.catch((err) => {
      cachedRuntimePromise = null;
      throw err;
    });
    return cachedRuntimePromise;
  }
  return init;
}

export interface LocalMerkleEncodeResult extends EncodedMerkleCardResult {
  cardRaw: Uint8Array;
  manifestHash: string | null;
}

/**
 * Encodes a FHIR Bundle or `{ bundle?, shlink? }` card contents document via `shc2-merkle-encode.wasm`
 * and packs it into an SHC2 card frame using registered codec `id: 2` (`shc2-merkle`).
 */
export async function encodeLocalMerkle(
  doc: unknown,
  domainName?: string | null,
  opts?: { hashMode?: MerkleHashMode; prepare?: PreparePolicy; root?: string },
): Promise<LocalMerkleEncodeResult> {
  const rt = await getLocalMerkleRuntime(opts?.root);
  const manifestHash = rt.manifestHashForDomain(domainName);
  const enc = await encodeMerkleCard(doc, manifestHash, rt.fetcher, {
    encoder: rt.encoder,
    a0BaselineHash: rt.a0BaselineHash,
    hashMode: opts?.hashMode ?? (manifestHash ? 3 : 0),
    ...(opts?.prepare ? { prepare: opts.prepare } : {}),
  });
  const cardRaw = pack({ codec: { id: MERKLE_CODEC_ID }, input: enc.bytes });
  return { ...enc, cardRaw, manifestHash };
}

/**
 * Decodes either a full packed SHC2 card (`id: 2`) or raw `SH2` wire bytes via `shc2-merkle-decode.wasm`.
 */
export async function decodeLocalMerkle(
  cardOrWireBytes: Uint8Array,
  opts?: { root?: string },
): Promise<DecodedMerkleCardResult> {
  const rt = await getLocalMerkleRuntime(opts?.root);
  const isRawSh2 =
    cardOrWireBytes.length >= 3 &&
    cardOrWireBytes[0] === 0x53 &&
    cardOrWireBytes[1] === 0x48 &&
    cardOrWireBytes[2] === 0x32;
  const wireBytes = isRawSh2 ? cardOrWireBytes : parse(cardOrWireBytes).input;
  return decodeMerkleCard(wireBytes, rt.fetcher, {
    decoder: rt.decoder,
    a0BaselineHash: rt.a0BaselineHash,
    aliasMap: rt.aliasMap,
    knownManifestHashes: Object.values(rt.manifests),
  });
}

export interface LocalMerkleRoundTripResult {
  encBytes: Uint8Array;
  cardRaw: Uint8Array;
  decText: string;
  doc: any;
  bundle?: any;
  shlink?: any;
  manifestHash: string | null;
}

/** Encodes and decodes a document through the real unified Merkle v1 WASMs + local MKV1 pack store. */
export async function roundTripLocalMerkle(
  doc: unknown,
  domainName?: string | null,
  opts?: { hashMode?: MerkleHashMode; prepare?: PreparePolicy; root?: string },
): Promise<LocalMerkleRoundTripResult> {
  const enc = await encodeLocalMerkle(doc, domainName, opts);
  const dec = await decodeLocalMerkle(enc.bytes, { root: opts?.root });
  return {
    encBytes: enc.bytes,
    cardRaw: enc.cardRaw,
    decText: dec.text,
    doc: dec.doc,
    bundle: dec.bundle,
    shlink: dec.shlink,
    manifestHash: enc.manifestHash,
  };
}

/**
 * Shared test adapter exposing `encodeCodec`, `runCodec`, and `callCodecExport` backed by the
 * unified `shc2-merkle-encode.wasm` + `shc2-merkle-decode.wasm` + domain `MKV1` pack.
 */
export function makeMerkleTestCodec(domainName: string) {
  return {
    wasmMod: { domain: domainName } as unknown as WebAssembly.Module,
    encodeCodec: async (_mod: unknown, input: unknown) => {
      // JSON text goes to the encoder unchanged, so number lexemes survive.
      const enc = await encodeLocalMerkle(input, domainName);
      return {
        bytes: enc.bytes,
        outputBytes: enc.bytes.length,
        memoryBytes: 0,
        milliseconds: enc.milliseconds,
      };
    },
    runCodec: async (_mod: unknown, wire: Uint8Array) => {
      const dec = await decodeLocalMerkle(wire);
      return {
        bundle: dec.bundle,
        shlink: dec.shlink,
        text: dec.text,
        outputBytes: new TextEncoder().encode(dec.text).length,
        memoryBytes: 0,
        milliseconds: dec.milliseconds,
      };
    },
    callCodecExport: async (_mod: unknown, fn: string, input: string | Uint8Array) => {
      if (fn === "shc_encode") {
        try {
          const text = typeof input === "string" ? input : new TextDecoder().decode(input);
          JSON.parse(text); // reject invalid JSON with the usual error
          const enc = await encodeLocalMerkle(text, domainName);
          return { status: 0, bytes: enc.bytes, text: "", milliseconds: enc.milliseconds };
        } catch (e) {
          return { status: 1, bytes: new Uint8Array(0), text: (e as Error).message, milliseconds: 0 };
        }
      }
      if (fn === "shc_decode") {
        try {
          const wire = typeof input === "string" ? new TextEncoder().encode(input) : input;
          const dec = await decodeLocalMerkle(wire);
          return {
            status: 0,
            bytes: new TextEncoder().encode(dec.text),
            text: dec.text,
            milliseconds: dec.milliseconds,
          };
        } catch (e) {
          return { status: 1, bytes: new Uint8Array(0), text: (e as Error).message, milliseconds: 0 };
        }
      }
      return { status: 2, bytes: new Uint8Array(0), text: `unsupported export ${fn}`, milliseconds: 0 };
    },
  };
}
