// A release binds the decoder, Base Pack, and use-case promises together.
// Selection describes offline availability. It is independent of clinical conformance.
import registry from "../registry.json";
import { computeSha256Hex, MerkleObjectFetcher } from "./merkle-store.ts";
import { decodeMerkleCardInWorker, type MerkleWorkerClient } from "./merkle-worker.ts";
import { decodeMerkleCard, MerkleWasmDecoder, parseMerkleCardHeader } from "./merkle-wasm.ts";
import { sha256Sync } from "./sha256.ts";
import { hex } from "./encoding.ts";

export interface PackCatalog {
  decoder: string;
  base: string;
  packs: { name: string; hash: string; variantOf?: string }[];
}

const shared = registry.merkle;
export const catalog: PackCatalog = {
  decoder: shared.decoderSha256,
  base: shared.a0Baseline,
  packs: shared.manifests.map(({ domain, sha256 }) => ({
    name: domain,
    hash: sha256,
    ...(domain === "ips-eu" ? { variantOf: "ips-full" } : {}),
  })),
};

// SHA-256 of the exact release document. Clients pin this through their own
// distribution channel. A card never chooses or updates the catalog.
export function serializeCatalog(c: PackCatalog) {
  return JSON.stringify(c, null, 2) + "\n";
}
export const catalogText = serializeCatalog(catalog);
export const release = hex(sha256Sync(new TextEncoder().encode(catalogText)));

export function selectPacks(uses: readonly string[], c = catalog) {
  const names = new Set(uses);
  for (const name of uses) {
    const pack = c.packs.find((p) => p.name === name);
    if (!pack) throw Error("Unknown catalog use: " + name);
    if (pack.variantOf) {
      if (!c.packs.some((p) => p.name === pack.variantOf && !p.variantOf))
        throw Error("Missing primary Pack for " + name);
      names.add(pack.variantOf);
    }
  }
  const packs = c.packs.filter((p) => names.has(p.name));
  if (packs.length !== names.size || new Set(packs.map((p) => p.name)).size !== names.size)
    throw Error("Missing or duplicate Pack in catalog");
  const hashes = [c.base, ...packs.map((p) => p.hash)];
  if (new Set(hashes).size !== hashes.length) throw Error("Duplicate Pack digest");
  return { packs, hashes };
}

// Lookup only. A new use without a catalog entry defaults to Base.
export function recommendedPack(use: string) {
  return catalog.packs.find((p) => p.name === use && !p.variantOf)?.name ?? null;
}

// The installer can use mirrors or local storage. The returned decode function
// is isolated from that source and only accepts SH2 payloads after envelope checks.
export async function prepareOfflineReader(
  uses: readonly string[],
  wasm: Uint8Array,
  source: MerkleObjectFetcher,
  pinned: PackCatalog = catalog,
  worker?: MerkleWorkerClient,
) {
  const { hashes } = selectPacks(uses, pinned);
  const release = hex(sha256Sync(new TextEncoder().encode(serializeCatalog(pinned))));
  const expectedDecoder = pinned.decoder;
  const wasmBytes = new Uint8Array(wasm);
  if ((await computeSha256Hex(wasmBytes)) !== expectedDecoder) throw Error("Catalog decoder digest mismatch");
  const decoderOpts = { wasmBytes, sha256: expectedDecoder };
  const decoder = worker ? undefined : await MerkleWasmDecoder.create(decoderOpts);
  if (worker) await worker.init("decode", decoderOpts);
  const offline = new MerkleObjectFetcher({
    mirrors: [],
    enableBrowserCache: false,
    fetchFn: async () => {
      throw Error("Offline reader cannot fetch");
    },
  });
  const objects = new Map<string, Uint8Array>();
  for (const hash of hashes) {
    const group = await source.fetchManifestWithChildren(hash, {
      inspectManifest: (raw) => worker ? worker.inspectManifest("decode", raw) : decoder!.inspectManifest(raw),
    });
    for (const [id, bytes] of group.objects)
      if (!objects.has(id)) {
        await offline.putObject(bytes, id);
        objects.set(id, bytes);
      }
  }
  return {
    release,
    objects,
    wasmBytes,
    bytes: [...objects.values()].reduce((sum, b) => sum + b.length, 0),
    async decode(input: Uint8Array) {
      offline.resetTelemetry();
      const h = parseMerkleCardHeader(input);
      if (h.hashMode === 3 && !hashes.includes(h.manifestHash!))
        throw Error("Pack unavailable offline: " + h.manifestHash);
      if (worker) return decodeMerkleCardInWorker(input, offline, {
        workerClient: worker, decoderOpts, a0BaselineHash: hashes[0],
      });
      return decodeMerkleCard(input, offline, {
        decoder,
        a0BaselineHash: hashes[0],
      });
    },
  };
}
