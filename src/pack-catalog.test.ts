import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { catalog, recommendedPack, selectPacks, prepareOfflineReader } from "./pack-catalog.ts";
import { encodeLocalMerkle, getLocalMerkleRuntime } from "./merkle-local.ts";
import { MerkleObjectFetcher } from "./merkle-store.ts";
import sample from "../codecs/bp-smbp/examples/minimal-7d.json";

test("each known use has exactly one preferred Pack in its offline set", () => {
  expect(Object.keys(catalog.uses).sort()).toEqual(
    readdirSync(new URL("../cards", import.meta.url))
      .filter((n) => n.endsWith(".json"))
      .map((n) => n.slice(0, -5))
      .sort(),
  );
  for (const use of Object.keys(catalog.uses)) {
    const { packs } = selectPacks([use, use]);
    expect(packs.filter((p) => p.name === recommendedPack(use))).toHaveLength(1);
  }
  expect(recommendedPack("independent")).toBeNull();
  expect(selectPacks([]).hashes).toEqual([catalog.base]);
  expect(selectPacks(["ips-full"]).packs.map((p) => p.name)).toEqual(["ips-full", "ips-eu"]);
  expect(() => selectPacks(["typo"])).toThrow("Unknown catalog use");
  expect(selectPacks(Object.keys(catalog.uses)).packs).toHaveLength(catalog.packs.length);
});

test("BP installation works after disconnect and refuses uninstalled Packs", async () => {
  const rt = await getLocalMerkleRuntime();
  const bp = await prepareOfflineReader(["bp-smbp"], rt.decodeWasmBytes, rt.fetcher);
  // Restart on just the installed objects. No fallback mirror or issuer.
  let calls = 0;
  const disk = new MerkleObjectFetcher({
    initialObjects: bp.objects,
    mirrors: [],
    enableBrowserCache: false,
    fetchFn: async () => {
      calls++;
      throw Error("disconnected");
    },
  });
  const reader = await prepareOfflineReader(["bp-smbp"], bp.wasmBytes, disk);
  for (const [domain, hashMode] of [
    [null, 0],
    ["bp-smbp", 3],
    ["bp-smbp", 2],
  ] as const) {
    const card = await encodeLocalMerkle(sample, domain, { hashMode });
    const result = await reader.decode(card.bytes);
    expect(result.doc).toEqual(sample);
    expect(result.telemetry.networkFetches).toBe(0);
  }
  const other = await encodeLocalMerkle(sample, "dental-chart");
  await expect(reader.decode(other.bytes)).rejects.toThrow("unavailable offline");
  expect(calls).toBe(0);
  const bad = bp.wasmBytes.slice();
  bad[0] ^= 1;
  await expect(prepareOfflineReader([], bad, disk)).rejects.toThrow("digest mismatch");
  const corrupt = new Map(bp.objects);
  const bytes = corrupt.get(catalog.base)!.slice();
  bytes[bytes.length - 1] ^= 1;
  corrupt.set(catalog.base, bytes);
  await expect(
    prepareOfflineReader([], bp.wasmBytes, new MerkleObjectFetcher({ initialObjects: corrupt, mirrors: [] })),
  ).rejects.toThrow();
}, 30000);
