import { describe, expect, test } from "bun:test";
import { createViewerStore, normalizePasteToSource } from "./viewer-store.ts";
import { UNSIGNED_AUTH } from "../core/viewer/auth-check.ts";
import { resolveCardAlias } from "../core/viewer/aliases.ts";
import { CardError, UnknownLink, type LoadedRecord } from "../core/viewer/load.ts";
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
});
