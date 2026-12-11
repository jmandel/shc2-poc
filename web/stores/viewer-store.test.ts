import { describe, expect, test } from "bun:test";
import { createViewerStore, normalizePasteToSource } from "./viewer-store.ts";
import { UNSIGNED_AUTH } from "../core/viewer/auth-check.ts";
import { resolveCardAlias } from "../core/viewer/aliases.ts";
import { CardError, UnknownLink, type LoadedRecord, type LoadProgress } from "../core/viewer/load.ts";
import { fetchVerifiedWasm, WasmModuleCache, type WasmLoadProgress } from "../../src/wasm-loader.ts";
import { hex, sha256 } from "../../src/host.ts";
import { buildComposeHandoff, extractBundleSafetyAlerts, isSubsettedBundle } from "../core/viewer/state.ts";

const sampleBundle = {
  resourceType: "Bundle",
  type: "collection",
  meta: {
    tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED" }],
  },
  entry: [
    {
      resource: {
        resourceType: "Flag",
        status: "active",
        code: { text: "Latex allergy" },
      },
    },
    {
      resource: {
        resourceType: "Consent",
        status: "active",
        provision: { type: "deny", purpose: [{ display: "Marketing" }] },
      },
    },
  ],
};

describe("web/stores/viewer-store.ts (headless Zustand store)", () => {
  test("transitions cleanly from landing -> loading -> ready, and toggles plugin / view mode", async () => {
    const fakeRec: LoadedRecord = {
      bundle: sampleBundle,
      text: JSON.stringify(sampleBundle),
      card: null,
      envelope: null,
      innerRawBody: null,
      auth: UNSIGNED_AUTH,
      shlink: {
        url: "https://example.org/shl/demo.jwe",
        key: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        flag: "U",
        label: "Full Record",
      },
    };
    const store = createViewerStore({
      loadRecordImpl: async () => fakeRec,
      resolveShlinkImpl: async () =>
        ({
          localDemoShl: false,
          activeIndex: 0,
          resolvedFiles: [
            {
              index: 0,
              sourceKind: "fhir",
              contentType: "application/fhir+json",
              bundle: { resourceType: "Bundle", type: "collection", entry: [] },
              text: '{"resourceType":"Bundle","type":"collection","entry":[]}',
              trust: {
                kind: "linked-unsigned",
                trustLevel: "caution",
                loud: false,
                label: "Unsigned linked record",
              },
            },
          ],
        }) as any,
    });

    expect(store.getState().status).toBe("landing");

    await store.getState().loadSource({ kind: "json", text: JSON.stringify(sampleBundle) });
    expect(store.getState().status).toBe("ready");
    expect(store.getState().active?.viewMode).toBe("offline");

    store.getState().setActivePluginId("fhir-generic");
    expect(store.getState().active?.activePluginId).toBe("fhir-generic");

    await store.getState().fetchShlink();
    expect(store.getState().active?.viewMode).toBe("remote");
    expect(store.getState().active?.resolvedShlink?.resolvedFiles.length).toBe(1);

    store.getState().setViewMode("offline");
    expect(store.getState().active?.viewMode).toBe("offline");
  });

  test("handles CardError and UnknownLink cleanly without throwing", async () => {
    const store1 = createViewerStore({
      loadRecordImpl: async () => {
        throw new UnknownLink("Bad URL fragment");
      },
    });
    await store1.getState().loadSource({ kind: "unknown", fragment: "#bogus" });
    expect(store1.getState().status).toBe("error");
    expect(store1.getState().error?.heading).toContain("wasn't recognized");

    const store2 = createViewerStore({
      loadRecordImpl: async () => {
        throw new CardError("Check failed");
      },
    });
    await store2.getState().loadSource({ kind: "shc2", digits: "1234" });
    expect(store2.getState().status).toBe("error");
    expect(store2.getState().error?.message).toBe("Check failed");
  });

  test("extracts SUBSETTED, active Flag, and deny Consent safety alerts purely", () => {
    expect(isSubsettedBundle(sampleBundle)).toBe(true);
    const alerts = extractBundleSafetyAlerts(sampleBundle);
    expect(alerts.flags).toHaveLength(1);
    expect(alerts.flags[0]!.text).toBe("Latex allergy");
    expect(alerts.denyConsents).toEqual(["Marketing"]);
    expect(normalizePasteToSource("https://lab.smarthealth.cards/#shc2:/1234 5678")).toEqual({
      kind: "hash",
      hash: "shc2:/12345678",
    });
  });

  test("rewrites alias and legacy sample loads to canonical #shc2:/b/... hash and preserves Compose handoff preset", async () => {
    const resolvedCgm = resolveCardAlias("cgm-agp/libre-14d")!;
    const resolvedCycle = resolveCardAlias("copper-iud")!;
    const compacted: string[] = [];

    const makeCardRecord = (codecName: string, bytes: Uint8Array): LoadedRecord => ({
      bundle: sampleBundle,
      text: JSON.stringify(sampleBundle),
      card: {
        bytes,
        cardBytes: bytes.length,
        digits: bytes.length,
        codecId: null,
        codecName,
        codecSha256: "0".repeat(64),
        bundleBytes: 1000,
        milliseconds: 2,
        shlinkOnly: false,
      },
      envelope: null,
      innerRawBody: null,
      auth: UNSIGNED_AUTH,
    });

    const store = createViewerStore({
      loadRecordImpl: async (src) => {
        if (src.kind === "alias") return makeCardRecord("cgm-agp", resolvedCgm.cardBytes);
        return makeCardRecord("cycle-log", resolvedCycle.cardBytes);
      },
      onCompactHash: (h) => compacted.push(h),
    });

    await store.getState().loadSource({ kind: "alias", name: "cgm-agp" });
    expect(store.getState().status).toBe("ready");
    expect(compacted).toEqual([resolvedCgm.compactHash]);
    expect(compacted[0]!.startsWith("#shc2:/b/")).toBe(true);

    const cgmHandoff = buildComposeHandoff(store.getState().active!);
    expect(cgmHandoff.targetUrl).toBe("../compose/?from=view&codec=cgm-agp&sample=libre-14d");

    await store.getState().loadSource({ kind: "sample", name: "copper-iud" });
    expect(compacted).toEqual([resolvedCgm.compactHash, resolvedCycle.compactHash]);

    const cycleHandoff = buildComposeHandoff(store.getState().active!);
    expect(cycleHandoff.targetUrl).toBe("../compose/?from=view&codec=cycle-log&sample=copper-iud");
  });

  test("tracks live LoadProgress updates through loadSource and clears cleanly on ready or superseded loads", async () => {
    const fakeRec: LoadedRecord = {
      bundle: sampleBundle,
      text: JSON.stringify(sampleBundle),
      card: null,
      envelope: null,
      innerRawBody: null,
      auth: UNSIGNED_AUTH,
    };
    const seen: (LoadProgress | null)[] = [];
    let releaseFirst!: () => void;
    let firstOnProgress: ((p: LoadProgress) => void) | undefined;

    const store = createViewerStore({
      loadRecordImpl: async (src, opts) => {
        if (src.kind === "alias" && src.name === "slow") {
          firstOnProgress = opts?.onProgress;
          opts?.onProgress?.({
            stage: "downloading-codec",
            label: "Downloading ips-full codec",
            detail: "3.86 MB of 7.72 MB (50%)",
            codecName: "ips-full",
            loadedBytes: 3_860_000,
            totalBytes: 7_720_000,
            percent: 46,
          });
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
          return fakeRec;
        }
        opts?.onProgress?.({
          stage: "decoding",
          label: "Decoding clinical record",
          codecName: "cycle-log",
          percent: 97,
        });
        return fakeRec;
      },
    });

    const unsub = store.subscribe((s) => seen.push(s.progress));
    const slowPromise = store.getState().loadSource({ kind: "alias", name: "slow" });
    expect(store.getState().status).toBe("loading");
    expect(store.getState().progress?.stage).toBe("downloading-codec");
    expect(store.getState().progress?.percent).toBe(46);

    // Supersede with a faster load; late progress from the stale first load must be ignored.
    const fastPromise = store.getState().loadSource({ kind: "alias", name: "fast" });
    await fastPromise;
    expect(store.getState().status).toBe("ready");
    expect(store.getState().progress).toBeNull();

    firstOnProgress?.({
      stage: "compiling-codec",
      label: "Stale compile",
      percent: 92,
    });
    expect(store.getState().progress).toBeNull();

    releaseFirst();
    await slowPromise;
    unsub();
    expect(seen.some((p) => p?.stage === "downloading-codec" && p.percent === 46)).toBe(true);
    expect(seen.some((p) => p?.stage === "decoding" && p.percent === 97)).toBe(true);
  });

  test("fetchVerifiedWasm and WasmModuleCache emit real chunked byte progress and respect gzip expectedBytes", async () => {
    const part1 = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const part2 = new Uint8Array(64).fill(0x00);
    const full = new Uint8Array(part1.length + part2.length);
    full.set(part1, 0);
    full.set(part2, part1.length);
    const digest = hex(await sha256(full));

    const makeChunkedFetch = (headers: Record<string, string>) =>
      (async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(part1);
              controller.enqueue(part2);
              controller.close();
            },
          }),
          { status: 200, headers },
        )) as unknown as typeof fetch;

    const events: WasmLoadProgress[] = [];
    const bytes = await fetchVerifiedWasm(
      {
        url: "https://example.org/codec.wasm",
        sha256: digest,
        expectedBytes: full.length,
        auditMode: false,
      },
      makeChunkedFetch({ "content-encoding": "gzip", "content-length": "20" }),
      (p) => events.push(p),
    );
    expect(bytes.length).toBe(full.length);
    const downloads = events.filter((e) => e.phase === "downloading");
    expect(downloads.some((e) => e.loadedBytes === part1.length && e.totalBytes === full.length)).toBe(true);
    expect(downloads.some((e) => e.loadedBytes === full.length && e.totalBytes === full.length)).toBe(true);
    expect(events[events.length - 1]).toEqual({
      phase: "verifying",
      loadedBytes: full.length,
      totalBytes: full.length,
      fromCache: false,
    });

    // Cache hit reports fromCache: true without pretending to download.
    const cache = new WasmModuleCache();
    await cache.getBytes(
      { url: "https://example.org/codec.wasm", sha256: digest, auditMode: false },
      makeChunkedFetch({ "content-length": String(full.length) }),
    );
    const cachedEvents: WasmLoadProgress[] = [];
    await cache.getBytes(
      { url: "https://example.org/codec.wasm", sha256: digest, auditMode: false },
      makeChunkedFetch({ "content-length": String(full.length) }),
      (p) => cachedEvents.push(p),
    );
    expect(cachedEvents).toEqual([
      { phase: "verifying", loadedBytes: full.length, totalBytes: full.length, fromCache: true },
    ]);
  });

  test("preloads unified Merkle decoder once and tracks merkleDecoderStatus transitions", async () => {
    let calls = 0;
    const store = createViewerStore({
      preloadMerkleDecoderImpl: async () => {
        calls++;
      },
    });
    expect(store.getState().merkleDecoderStatus).toBe("idle");
    await store.getState().preloadMerkleDecoder();
    expect(store.getState().merkleDecoderStatus).toBe("ready");
    await store.getState().preloadMerkleDecoder();
    expect(calls).toBe(1);

    const failStore = createViewerStore({
      preloadMerkleDecoderImpl: async () => {
        throw new Error("offline");
      },
    });
    await failStore.getState().preloadMerkleDecoder();
    expect(failStore.getState().merkleDecoderStatus).toBe("unavailable");
  });
});
