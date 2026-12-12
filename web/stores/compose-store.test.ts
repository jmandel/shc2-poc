import { describe, expect, test } from "bun:test";
import { createComposeStore } from "./compose-store.ts";
import { CUSTOM_ID, activeCodecName, effectiveLinkMode } from "../core/compose/state.ts";
import { DOMAIN_PRESETS, GENERIC_PRESETS } from "../core/compose/presets.ts";
import { selectContent, GENERIC, BASE, namedUses } from "../core/compose/issuer.ts";
import { catalog } from "../../src/pack-catalog.ts";
import { composeCard } from "../core/compose/pipeline.ts";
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

  test("choosing a recipe keeps the source intact and editing clears it", () => {
    const store = createComposeStore({ autoRecompute: false });
    const state = store.getState;
    state().selectPreset(DOMAIN_PRESETS.find((d) => d.codecName === "cycle-log")!.id);
    const source = state().jsonText;
    expect(state().recipe).toBeNull();
    state().setRecipe(1);
    expect(state().jsonText).toBe(source);
    const selected = selectContent(source, state());
    expect(selected.changes[0]?.receipt).toContain("Omitted");
    expect(selected.entries).toBeLessThan(JSON.parse(source).entry.length);
    expect(selected.assessment?.match).not.toBe("neither");
    const open = JSON.parse(source);
    open.entry[0].resource.extension = [{ url: "https://example.org/notes", valueString: "retain me" }];
    const openText = JSON.stringify(open);
    expect(() => selectContent(openText, state())).toThrow("require strict input");
    const unthinned = selectContent(openText, { ...state(), recipe: null, mode: "open" });
    expect(unthinned.assessment?.match).toBe("open");
    expect(JSON.parse(unthinned.text)).toEqual(open);
    const numeric = source.replace('"resourceType": "Bundle"', '"resourceType": "Bundle", "test": 1.500');
    expect(() => selectContent(numeric, state())).toThrow("numeric precision");
    state().setJsonText(numeric);
    expect(state().recipe).toBeNull();
    expect(selectContent(numeric, state()).text).toContain("1.500");
  });

  test("cycle ordering requires separate consent, and editing clears all selections", () => {
    const state = createComposeStore({ autoRecompute: false }).getState;
    state().selectPreset(DOMAIN_PRESETS.find((d) => d.codecName === "cycle-log")!.id);
    const source=state().jsonText;
    expect(state().order).toBeNull();
    state().setOrder({incidental:true, addresses:"resource-index"});
    state().setRecipe(0);
    const result=selectContent(source,state());
    expect(result.stages.map(s=>s.step)).toEqual(["source","cycle-log/v1","cycle-last-180-calendar-days"]);
    expect(result.ordering?.referencesChecked).toBeGreaterThan(0);
    expect(state().jsonText).toBe(source);
    state().setJsonText(source+" ");
    expect(state().order).toBeNull();
    expect(state().recipe).toBeNull();
  });

  test("a missing sample cannot issue the default record instead", async () => {
    const fetchImpl = async () => new Response("", { status: 404 });
    const state = createComposeStore({
      autoRecompute: false,
      fetchImpl: Object.assign(fetchImpl, { preconnect: fetch.preconnect }),
    }).getState;
    const pending = state().initFromParams({ codecParam: "bp-smbp", sampleParam: "missing" });
    expect(state().jsonText).toBe("");
    await pending;
    expect(state().jsonError).toContain("Could not load bp-smbp/missing");
    expect(state().output).toBeNull();
    state().resetPreset();
    expect(state().jsonText).toContain("Bundle");
    expect(state().jsonError).toBeNull();
  });

  test("a late Viewer sample cannot replace an issuer edit", async () => {
    const fetchImpl = async () => new Response('{"resourceType":"Bundle","entry":[]}');
    const state = createComposeStore({ autoRecompute: false, fetchImpl: Object.assign(fetchImpl, { preconnect: fetch.preconnect }) }).getState;
    const pending = state().initFromParams({ codecParam: "bp-smbp", sampleParam: "external" });
    expect(state().pendingExternalSample?.sample).toBe("external");
    const edited = '{"resourceType":"Bundle","id":"issuer-edit"}';
    state().setJsonText(edited);
    await pending;
    expect(state().jsonText).toBe(edited);
    expect(state().loadedExternalSample).toBeNull();
    expect(state().handoffBanner).toBeNull();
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

  test("all specialty examples pass open checks using the catalog recommendation", () => {
    const state = createComposeStore({ autoRecompute: false }).getState;
    expect([...namedUses].sort()).toEqual(catalog.packs.filter((p) => !p.variantOf).map((p) => p.name).sort());
    for (const preset of DOMAIN_PRESETS) {
      state().selectPreset(preset.id);
      expect(state().merkleManifestDomain).toBe(preset.codecName);
      expect(selectContent(state().jsonText, state()).assessment?.match).not.toBe("neither");
    }
  }, 60_000);

  test("open extras round-trip, strict rejects extras and missing core blocks issuance", async () => {
    const state = createComposeStore({ autoRecompute: false }).getState;
    await state().initFromParams({ codecParam: "bp-smbp" });
    const bundle = JSON.parse(state().jsonText);
    bundle.entry.find((e: any) => e.resource.resourceType === "Patient").resource.extension = [
      { url: "https://local.example/ratio", valueDecimal: 1.5 },
    ];
    state().setJsonText(JSON.stringify(bundle).replace('"valueDecimal":1.5', '"valueDecimal":1.500'));
    await state().recompute();
    const output = state().output!;
    expect(output.selected?.assessment?.match).toBe("open");
    const loaded = await loadFromBytes(output.cardBytes, { useWorker: false });
    expect(loaded.text).toContain("1.500");
    expect(output.merkle?.manifestDomain).toBe("bp-smbp");
    const breakdown = output.merkle!.breakdown!;
    expect(breakdown.totalBytes).toBe(output.payloadBytes);
    expect(breakdown.headerBytes + breakdown.textBytes + breakdown.arithBytes + breakdown.rawBytes).toBe(
      output.payloadBytes
    );
    state().setMode("strict");
    await state().recompute();
    expect(state().output).toBeNull();
    expect(state().jsonError).toContain("strict");
    state().setMode("open");
    state().setJsonText('{"resourceType":"Bundle","type":"collection","entry":[]}');
    await state().recompute();
    expect(state().jsonError).toContain("One patient");
    expect(state().output).toBeNull();
    state().setCardUse(GENERIC);
    expect(state().merkleManifestDomain).toBe(BASE);
    await state().recompute();
    expect(state().output?.selected?.assessment).toBeUndefined();
    expect(state().output?.cardBytes.length).toBeGreaterThan(0);
  }, 60_000);

  test("generic FHIR may choose a Pack independently of any clinical claim", async () => {
    const store = createComposeStore({ autoRecompute: false });
    store.getState().selectPreset(CUSTOM_ID);
    store.getState().setMerkleManifestDomain("ips-full");
    const composed = await composeCard({
      state: store.getState(),
      siteRootUrl: "https://lab.smarthealth.cards/",
    });
    expect(composed!.selected?.assessment).toBeUndefined();
    expect(composed!.merkle?.manifestDomain).toBe("ips-full");
    const loaded = await loadFromBytes(composed!.cardBytes, { useWorker: false });
    expect(loaded.bundle).toEqual(JSON.parse(store.getState().jsonText));
    expect(loaded.card?.codecId).toBe(2);
    expect(loaded.card?.merkle?.verified).toBe(true);
  });
});
