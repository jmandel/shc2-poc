// A release binds the decoder, Base Pack, aliases and use-case promises together.
// Selection describes offline availability. It is independent of clinical conformance.
import registry from "../registry.json";
import { computeSha256Hex, MerkleObjectFetcher } from "./merkle-store.ts";
import { decodeMerkleCard, MerkleWasmDecoder } from "./merkle-wasm.ts";
import { sha256Sync } from "./sha256.ts";
import { hex } from "./encoding.ts";

export interface PackCatalog {
  decoder: string;
  base: string;
  packs: { name: string; hash: string; alias: number }[];
  uses: Record<string, { preferred: string; also?: string[] }>;
}

const shared = registry.merkle;
export const catalog: PackCatalog = {
  decoder: shared.decoderSha256,
  base: shared.a0Baseline,
  packs: shared.manifests.map((m) => ({ name: m.domain, hash: m.sha256, alias: m.alias })),
  uses: {
    "ips-full": { preferred: "ips-full", also: ["ips-eu"] },
    "adi-polst": { preferred: "adi-polst" },
    "bp-smbp": { preferred: "bp-smbp" },
    "cgm-agp": { preferred: "cgm-agp" },
    "cied-implant": { preferred: "cied-implant" },
    "cycle-log": { preferred: "cycle-log" },
    "dental-chart": { preferred: "dental-chart" },
    "ecg-strip": { preferred: "ecg-strip" },
    "eye-exam": { preferred: "eye-exam" },
    "genetic-pedigree": { preferred: "genetic-pedigree" },
    "growth-chart": { preferred: "growth-chart" },
    "insurance-card": { preferred: "insurance-card" },
    "oncology-mcode": { preferred: "oncology-mcode" },
    "pgx-cpic": { preferred: "pgx-cpic" },
  },
};

// SHA-256 of the exact release document. Clients pin this through their own
// distribution channel. A card never chooses or updates the catalog.
export const catalogText = JSON.stringify(catalog, null, 2) + "\n";
export const release = hex(sha256Sync(new TextEncoder().encode(catalogText)));

export function selectPacks(uses: readonly string[], c = catalog) {
  const names = new Set<string>();
  for (const use of uses) {
    if (!Object.hasOwn(c.uses, use)) throw Error("Unknown catalog use: " + use);
    const { preferred, also = [] } = c.uses[use]!;
    names.add(preferred);
    for (const name of also) names.add(name);
  }
  const packs = c.packs.filter((p) => names.has(p.name));
  if (packs.length !== names.size || new Set(packs.map((p) => p.name)).size !== names.size)
    throw Error("Missing or duplicate Pack in catalog");
  const aliases = new Map(packs.map((p) => [p.alias, p.hash]));
  const hashes = [c.base, ...packs.map((p) => p.hash)];
  if (aliases.size !== packs.length || new Set(hashes.map((h) => h.slice(0, 32))).size !== hashes.length)
    throw Error("Ambiguous Pack alias or prefix");
  return { packs, aliases, hashes };
}

// Lookup only. A new use without a catalog entry defaults to Base.
export function recommendedPack(use: string) {
  return Object.hasOwn(catalog.uses, use) ? catalog.uses[use]!.preferred : null;
}

// The installer can use mirrors or local storage. The returned decode function
// is isolated from that source and only accepts SH2 payloads after envelope checks.
export async function prepareOfflineReader(
  uses: readonly string[],
  wasm: Uint8Array,
  source: MerkleObjectFetcher,
) {
  const { aliases, hashes } = selectPacks(uses);
  const wasmBytes = new Uint8Array(wasm);
  if ((await computeSha256Hex(wasmBytes)) !== catalog.decoder) throw Error("Catalog decoder digest mismatch");
  const decoder = await MerkleWasmDecoder.create({ wasmBytes });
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
      inspectManifest: (raw) => decoder.inspectManifest(raw),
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
      const h = decoder.inspectHeader(input);
      if (h.hashMode === 3 && !hashes.includes(h.manifestHash!))
        throw Error("Pack unavailable offline: " + h.manifestHash);
      return decodeMerkleCard(input, offline, {
        decoder,
        a0BaselineHash: hashes[0],
        aliasMap: aliases,
        knownManifestHashes: hashes,
      });
    },
  };
}
