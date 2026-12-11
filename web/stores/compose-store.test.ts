import { describe, expect, test } from "bun:test";
import { createComposeStore } from "./compose-store.ts";
import { CUSTOM_ID, activeCodecName, effectiveLinkMode } from "../core/compose/state.ts";
import { DOMAIN_PRESETS, GENERIC_PRESETS } from "../core/compose/presets.ts";
import { composeCard, buildPreparePolicy } from "../core/compose/pipeline.ts";
import { loadFromBytes } from "../core/viewer/load.ts";

describe("web/stores/compose-store.ts (headless Zustand store)", () => {
  test("initializes to first generic preset and switches cleanly across generic, domain, and custom presets", () => {
    const store = createComposeStore({ autoRecompute: false });
    expect(store.getState().presetId).toBe(GENERIC_PRESETS[0]!.id);
    expect(activeCodecName(store.getState())).toBe("fhir-generic");
    expect(store.getState().jsonDirty).toBe(false);

    const ipsPreset = DOMAIN_PRESETS.find((d) => d.codecName === "ips-full")!;
    store.getState().selectPreset(ipsPreset.id);
    expect(store.getState().presetId).toBe(ipsPreset.id);
    expect(activeCodecName(store.getState())).toBe("ips-full");
    expect(store.getState().shlTargetId).toBe("ips-polypharmacy-full");

    store.getState().selectPreset(CUSTOM_ID);
    expect(store.getState().presetId).toBe(CUSTOM_ID);
    expect(store.getState().jsonOpen).toBe(true);
    expect(store.getState().jsonDirty).toBe(true);
  });

  test("handles JSON edits, reset, link modes, auth types, and salt rotation headlessly", () => {
    const store = createComposeStore({ autoRecompute: false });
    const origSalt = store.getState().hashListSalt;

    store.getState().setJsonText('{"resourceType":"Bundle","type":"collection","entry":[]}', true);
    expect(store.getState().jsonDirty).toBe(true);

    store.getState().resetPreset();
    expect(store.getState().jsonDirty).toBe(false);

    store.getState().setLinkMode("summary-with-link");
    expect(effectiveLinkMode(store.getState())).toBe("summary-with-link");
    store.getState().setShlLabel("My Full Record", true);
    expect(store.getState().shlLabel).toBe("My Full Record");
    expect(store.getState().shlLabelCustomized).toBe(true);

    store.getState().setAuthType("hash-listed");
    expect(store.getState().authType).toBe("hash-listed");
    store.getState().setHashListRevoked(true);
    expect(store.getState().hashListRevoked).toBe(true);
    store.getState().rotateHashListSalt();
    expect(store.getState().hashListSalt).not.toBe(origSalt);
  });

  test("handles manual budget step toggling, target selection, and reset", () => {
    const store = createComposeStore({ autoRecompute: false });
    const cgmPreset = DOMAIN_PRESETS.find((d) => d.codecName === "cgm-agp" && d.sampleName === "libre-14d")!;
    store.getState().selectPreset(cgmPreset.id);

    store.getState().setBudgetTarget(25);
    expect(store.getState().budgetTarget).toBe(25);
    expect(store.getState().budgetMode).toBe("auto");

    store.getState().toggleBudgetStep("thin-7d-window", true);
    expect(store.getState().budgetMode).toBe("manual");
    expect(store.getState().budgetManualStepIds).toContain("thin-7d-window");
    expect(store.getState().budgetStepsOpen).toBe(true);

    store.getState().resetBudget();
    expect(store.getState().budgetTarget).toBe("off");
    expect(store.getState().budgetMode).toBe("auto");
    expect(store.getState().budgetManualStepIds).toEqual([]);
  });

  test("hydrates Viewer handoff payloads and supports dismissing handoff banner", async () => {
    const store = createComposeStore({ autoRecompute: false });
    await store.getState().initFromParams({
      fromParam: "view",
      handoff: {
        kind: "fhir-bundle",
        title: "Sample Bundle",
        bundleJson: '{"resourceType":"Bundle","type":"collection","entry":[]}',
      },
    });
    expect(store.getState().presetId).toBe(CUSTOM_ID);
    expect(store.getState().jsonOpen).toBe(true);
    expect(store.getState().handoffBanner).toContain("Sample Bundle");

    store.getState().dismissHandoff();
    expect(store.getState().handoffBanner).toBeNull();
  });

  test("composeCard emits root-level shareable linkText without view/ prefix", async () => {
    const store = createComposeStore({ autoRecompute: false });
    const ipsPreset = DOMAIN_PRESETS.find((d) => d.codecName === "ips-full")!;
    store.getState().selectPreset(ipsPreset.id);
    const out = await composeCard({
      state: store.getState(),
      siteRootUrl: "https://lab.smarthealth.cards/",
    });
    expect(out).not.toBeNull();
    expect(out!.linkText.startsWith("https://lab.smarthealth.cards/#shc2:/b/")).toBe(true);
    expect(out!.linkText).not.toContain("/view/#");
    expect(out!.viewerHref.startsWith("../view/#shc2:/b/")).toBe(true);
  });

  test("toggles Verbatim vs Prepared policy and Merkle-v1 manifest engine cleanly", () => {
    const store = createComposeStore({ autoRecompute: false });
    expect(store.getState().prepareMode).toBe("prepared");
    expect(buildPreparePolicy(store.getState())).toEqual({
      mode: "compact",
      refs: "resourceIndex",
      stripIds: true,
      stripEmptyMeta: true,
      stripGeneratedNarratives: true,
    });

    store.getState().setPrepareMode("verbatim");
    expect(store.getState().prepareMode).toBe("verbatim");
    expect(store.getState().preserveIds).toBe(true);
    expect(buildPreparePolicy(store.getState())).toEqual({
      mode: "verbatim",
      refs: "preserve",
      stripIds: false,
      keepIdsFor: [],
      stripEmptyMeta: false,
      stripGeneratedNarratives: false,
    });

    store.getState().setPrepareMode("prepared");
    store.getState().setStripGeneratedNarratives(false);
    expect(buildPreparePolicy(store.getState()).stripGeneratedNarratives).toBe(false);

    store.getState().setMerkleManifestDomain("ips-full");
    expect(store.getState().encodingEngine).toBe("merkle");
    expect(store.getState().merkleManifestDomain).toBe("ips-full");
  });

  test("end-to-end Merkle-v1 Compose (prepared) -> Viewer decode with single WASM and telemetry", async () => {
    const store = createComposeStore({ autoRecompute: false });
    store.getState().selectPreset(CUSTOM_ID);
    store.getState().setPrepareMode("prepared");
    store.getState().setMerkleManifestDomain("ips-full");

    const composed = await composeCard({
      state: store.getState(),
      siteRootUrl: "https://lab.smarthealth.cards/",
    });
    expect(composed).not.toBeNull();
    expect(composed!.compressionLabel).toBe("merkle-wasm");
    expect(composed!.thinningReport).toBeDefined();
    expect(composed!.thinningReport!.rewrittenRefs).toBeGreaterThanOrEqual(1);
    expect(composed!.thinningReport!.savedBytes).toBeGreaterThan(0);
    expect(composed!.merkle?.manifestDomain).toBe("ips-full");

    const loaded = await loadFromBytes(composed!.cardBytes, { useWorker: false });
    expect(loaded.bundle?.resourceType).toBe("Bundle");
    expect(loaded.bundle.entry.length).toBe(2);
    expect(loaded.card?.codecId).toBe(3);
    expect(loaded.card?.merkle?.verified).toBe(true);
    expect(loaded.card?.merkle?.manifestId).toBe("ips-full-v1");
    expect(loaded.card?.merkle?.objectCount).toBeGreaterThan(5);
  });
});
