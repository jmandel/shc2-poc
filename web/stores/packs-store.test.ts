import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PackCatalog } from "../core/packs/types.ts";
import { REPO_ROOT } from "../../tools/codec-catalog.ts";
import { buildPackCatalog, ensureMerklePackStore } from "../site/merkle-packs.ts";
import { createPacksStore, getSelectedManifest, getSharedObjectsRanked } from "./packs-store.ts";

describe("web/stores/packs-store.ts (headless Zustand store)", () => {
  test("loads catalog, selects manifests by domain/hash, filters, and verifies SHA-256 blobs", async () => {
    const packStore = ensureMerklePackStore({
      outDir: join(REPO_ROOT, "web/generated/packs"),
      allowStale: true,
    });
    const catalog: PackCatalog = buildPackCatalog({ packsDir: packStore.packsDir });
    const hashes: string[] = [];

    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("catalog.json")) {
        return new Response(JSON.stringify(catalog), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const m = url.match(/([0-9a-f]{64})\.bin$/);
      if (m) {
        const bytes = readFileSync(join(packStore.objectsDir, `${m[1]}.bin`));
        return new Response(bytes, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const store = createPacksStore({
      fetchImpl: mockFetch,
      catalogUrl: "./catalog.json",
      baseUrl: "../",
      onHashChange: (h) => hashes.push(h),
    });

    await store.getState().loadCatalog("#dental-chart");
    expect(store.getState().status).toBe("ready");
    expect(store.getState().selectedDomain).toBe("dental-chart");

    const dental = getSelectedManifest(store.getState())!;
    expect(dental.domain).toBe("dental-chart");
    expect(dental.children.length).toBeGreaterThan(3);

    // Select by SHA-256 hash prefix
    const ips = catalog.manifests.find((m) => m.domain === "ips-full")!;
    store.getState().selectManifest(ips.sha256.slice(0, 16));
    expect(store.getState().selectedDomain).toBe("ips-full");
    expect(hashes).toContain("#ips-full");

    // Verify real MKV1 manifest blob SHA-256 via WebCrypto
    await store.getState().verifyObjectInBrowser(ips.sha256);
    const vState = store.getState().verifications[ips.sha256];
    expect(vState?.status).toBe("verified");
    expect(vState?.computedSha256).toBe(ips.sha256);

    // Tampered blob must fail SHA-256 check
    const tamperStore = createPacksStore({
      fetchImpl: (async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })) as unknown as typeof fetch,
      baseUrl: "../",
    });
    tamperStore.getState().setCatalogDirect(catalog);
    await tamperStore.getState().verifyObjectInBrowser(ips.sha256);
    expect(tamperStore.getState().verifications[ips.sha256]?.status).toBe("error");
    expect(tamperStore.getState().verifications[ips.sha256]?.error).toContain("SHA-256 mismatch");

    // Shared ranking returns shared atomic objects first
    const ranked = getSharedObjectsRanked(catalog);
    expect(ranked.length).toBeGreaterThan(10);
    expect(ranked[0]!.sharedCount).toBe(15);
  });
});
