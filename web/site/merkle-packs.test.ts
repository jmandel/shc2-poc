import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildPackCatalog,
  decodeCbor,
  ensureMerklePackStore,
  loadMerkleV1Benchmarks,
  normalizeManifestDomain,
} from "./merkle-packs.ts";
import { REPO_ROOT } from "../../tools/codec-catalog.ts";

describe("web/site/merkle-packs.ts", () => {
  test("decodes deterministic RFC 8949 CBOR maps, arrays, ints, text, and bools", () => {
    // CBOR: { "a": 1, "b": [true, -2, "hi"] }
    const bytes = new Uint8Array([
      0xa2,
      0x61, 0x61, 0x01,
      0x61, 0x62, 0x83, 0xf5, 0x21, 0x62, 0x68, 0x69,
    ]);
    expect(decodeCbor(bytes)).toEqual({ a: 1, b: [true, -2, "hi"] });
  });

  test("normalizes build_packs manifest keys to site display slugs", () => {
    expect(normalizeManifestDomain("ips")).toBe("ips-full");
    expect(normalizeManifestDomain("ips_eu")).toBe("ips-eu");
    expect(normalizeManifestDomain("a0_baseline")).toBe("a0-baseline");
    expect(normalizeManifestDomain("cycle-log")).toBe("cycle-log");
  });

  test("loads 14-domain Merkle v1 benchmarks from measurements/merkle-v1.json", () => {
    const data = loadMerkleV1Benchmarks();
    expect(data.domains.length).toBe(14);
    expect(data.bundlesVerified).toBeGreaterThanOrEqual(91);
    const ips = data.domains.find((d) => d.domain === "ips-full");
    expect(ips).toBeDefined();
    expect(ips!.medianA4_32Bytes).toBeGreaterThan(0);
    expect(ips!.qrVersionA4_32).toBeGreaterThan(0);
    expect(data.totals.legacyTotalWasmBytes).toBeGreaterThan(20_000_000);
  });

  test("emits MKV1 pack store and compiles complete 15-domain catalog.json", () => {
    const store = ensureMerklePackStore({
      outDir: join(REPO_ROOT, "web/generated/packs"),
      allowStale: true,
    });
    expect(existsSync(store.manifestsJsonPath)).toBe(true);

    const catalog = buildPackCatalog({ packsDir: store.packsDir });
    expect(catalog.schemaVersion).toBe(1);
    expect(catalog.summary.domainManifestCount).toBe(15);
    expect(catalog.manifests.length).toBe(16); // 15 domains + a0-baseline
    expect(catalog.summary.uniqueObjectCount).toBeGreaterThanOrEqual(80);
    expect(catalog.summary.sharedBaseBytes).toBeGreaterThan(7_000_000);
    expect(catalog.summary.combinedOverlayBytes).toBeGreaterThan(50_000);
    expect(catalog.summary.combinedOverlayBytes).toBeLessThan(300_000);
    expect(catalog.summary.dedupFactor).toBeGreaterThan(5);

    const domains = new Set(catalog.manifests.map((m) => m.domain));
    for (const expected of [
      "ips-full",
      "ips-eu",
      "dental-chart",
      "cycle-log",
      "ecg-strip",
      "cgm-agp",
      "pgx-cpic",
      "bp-smbp",
      "cied-implant",
      "adi-polst",
      "insurance-card",
      "eye-exam",
      "oncology-mcode",
      "growth-chart",
      "genetic-pedigree",
    ]) {
      expect(domains.has(expected), `missing domain manifest ${expected}`).toBe(true);
    }

    const ips = catalog.manifests.find((m) => m.domain === "ips-full")!;
    expect(ips.children.length).toBeGreaterThan(5);
    expect(ips.counts.schema).toBe(1);
    expect(ips.counts.vocab).toBeGreaterThanOrEqual(1);
    expect(ips.children.some((c) => c.sharedCount >= 10)).toBe(true);
  }, 120_000);
});
