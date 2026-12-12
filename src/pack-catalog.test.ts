import { expect, test } from "bun:test";
import { MerkleWorkerClient } from "./merkle-worker.ts";
import { readdirSync } from "node:fs";
import { catalog, recommendedPack, selectPacks, prepareOfflineReader } from "./pack-catalog.ts";
import { encodeLocalMerkle, getLocalMerkleRuntime } from "./merkle-local.ts";
import { MerkleObjectFetcher } from "./merkle-store.ts";
import sample from "../codecs/bp-smbp/examples/minimal-7d.json";

test("each known use has exactly one preferred Pack in its offline set", () => {
  expect(
    catalog.packs
      .filter((p) => !p.variantOf)
      .map((p) => p.name)
      .sort(),
  ).toEqual(
    readdirSync(new URL("../cards", import.meta.url))
      .filter((n) => n.endsWith(".json"))
      .map((n) => n.slice(0, -5))
      .sort(),
  );
  for (const use of catalog.packs.filter((p) => !p.variantOf).map((p) => p.name)) {
    const { packs } = selectPacks([use, use]);
    expect(packs.filter((p) => p.name === recommendedPack(use))).toHaveLength(1);
  }
  expect(recommendedPack("independent")).toBeNull();
  expect(selectPacks([]).hashes).toEqual([catalog.base]);
  expect(selectPacks(["ips-full"]).packs.map((p) => p.name)).toEqual(["ips-full"]);
  expect(
    selectPacks(["ips-eu"])
      .packs.map((p) => p.name)
      .sort(),
  ).toEqual(["ips-eu", "ips-full"]);
  expect(recommendedPack("ips-eu")).toBeNull();
  expect(() => selectPacks(["typo"])).toThrow("Unknown catalog use");
  expect(selectPacks(catalog.packs.map((p) => p.name)).packs).toHaveLength(catalog.packs.length);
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
  for (const domain of [null, "bp-smbp"]) {
    const card = await encodeLocalMerkle(sample, domain);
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

test("regional IPS requires explicit installation", async () => {
  const rt = await getLocalMerkleRuntime();
  const standard = await prepareOfflineReader(["ips-full"], rt.decodeWasmBytes, rt.fetcher);
  const regional = await prepareOfflineReader(["ips-eu"], rt.decodeWasmBytes, rt.fetcher);
  const { default: record } = await import("../codecs/ips-full/examples/mikko-virtanen-eu-ips.json");
  const regular = await encodeLocalMerkle(record, "ips-full");
  const eu = await encodeLocalMerkle(record, "ips-eu");
  await expect(standard.decode(eu.bytes)).rejects.toThrow("unavailable offline");
  for (const [reader, card] of [
    [standard, regular],
    [regional, regular],
    [regional, eu],
  ] as const) {
    const decoded = await reader.decode(card.bytes);
    expect(decoded.doc).toEqual(record);
    expect(decoded.telemetry.networkFetches).toBe(0);
  }
});

test("installed worker can restart and decode without a network or new installation", async () => {
  const rt = await getLocalMerkleRuntime();
  const worker = new MerkleWorkerClient();
  try {
    const reader = await prepareOfflineReader(["bp-smbp"], rt.decodeWasmBytes, rt.fetcher, catalog, worker);
    const card = await encodeLocalMerkle(sample, "bp-smbp");
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await reader.decode(card.bytes);
      expect(worker.isEngineReady("decode")).toBe(true);
      expect(result.doc).toEqual(sample);
      expect(result.telemetry.networkFetches).toBe(0);
      worker.dispose();
    }
  } finally {
    worker.dispose();
  }
}, 30000);

test("A failed update leaves old cards usable, and a retained release can be reopened", async () => {
  const rt = await getLocalMerkleRuntime();
  const old = await prepareOfflineReader(["bp-smbp"], rt.decodeWasmBytes, rt.fetcher);
  const fixture = await encodeLocalMerkle(sample, "bp-smbp");
  // A new catalog removes a previously offered use case. Its digests are immutable.
  const next = { ...catalog, packs: catalog.packs.filter((p) => p.name !== "bp-smbp") };
  const corrupted = rt.decodeWasmBytes.slice();
  corrupted[0] ^= 1;
  await expect(prepareOfflineReader([], corrupted, rt.fetcher, next)).rejects.toThrow(
    "decoder digest mismatch",
  );
  expect((await old.decode(fixture.bytes)).doc).toEqual(sample);
  const replacement = await prepareOfflineReader([], rt.decodeWasmBytes, rt.fetcher, next);
  expect(replacement.release).not.toBe(old.release);
  await expect(replacement.decode(fixture.bytes)).rejects.toThrow("Pack unavailable offline");
  const restored = await prepareOfflineReader(
    ["bp-smbp"],
    old.wasmBytes,
    new MerkleObjectFetcher({
      initialObjects: old.objects,
      mirrors: [],
      enableBrowserCache: false,
      fetchFn: async () => {
        throw Error("offline");
      },
    }),
    catalog,
  );
  expect(restored.release).toBe(old.release);
  expect((await restored.decode(fixture.bytes)).doc).toEqual(sample);
});

test("decoder pins apply to caller bytes and warm workers", async () => {
  const { MerkleWasmDecoder } = await import("./merkle-wasm.ts");
  const { decodeWasmBytes: wasmBytes } = await getLocalMerkleRuntime();
  const wrong = { wasmBytes, sha256: "0".repeat(64) };
  await expect(MerkleWasmDecoder.create(wrong)).rejects.toThrow(/SHA-256/);
  const worker = new MerkleWorkerClient();
  try {
    await expect(worker.init("decode", wrong)).rejects.toThrow(/SHA-256/);
    await worker.init("decode", { wasmBytes, sha256: catalog.decoder });
    await expect(worker.init("decode", wrong)).rejects.toThrow(/digest changed/);
  } finally {
    worker.dispose();
  }
});
