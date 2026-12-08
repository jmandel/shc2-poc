import { describe, expect, test } from "bun:test";
import type { CycleLog } from "../../codecs/cycle-log/model-lib.ts";
import { CHECK_BYTES, pack } from "../../src/card.ts";
import { bytesToDigits } from "../../src/transport.ts";
import { byteMap, HASH_CODEC_REF_BYTES } from "../site/shared/bytemap.ts";
import { cycleSpans, glossary, type Trace } from "../site/shared/trace.ts";
import {
  ALL_SYMBOLS_PAGE,
  bestLearningSummary,
  blocksForDay,
  computeDayCosts,
  computePrefixTruncationChecks,
  dayFacts,
  DEFAULT_PERSONA,
  formatExplainHash,
  glossParts,
  groupCategorySymbols,
  parseExplainHash,
  type ExplainCard,
  type TraceWithPool,
} from "../core/explain/model.ts";
import { createExplainStore } from "./explain-store.ts";

function makeSyntheticCard(persona = "copper-iud"): ExplainCard {
  const model: CycleLog = {
    bleeding: [
      { date: "2026-01-01", value: "moderate" },
      { date: "2026-01-02", value: "light" },
      { date: "2026-01-29", value: "heavy" },
    ],
    symptoms: [
      { date: "2026-01-01", value: { coding: [{ system: "http://snomed.info/sct", code: "431416001" }] } },
      { date: "2026-01-02T08:30-05:00", value: { coding: [{ system: "http://snomed.info/sct", code: "25064002" }] } },
    ],
    sleep: [
      { date: "2026-01-01", value: 450 },
      { date: "2026-01-01T14:00-05:00", value: 60 },
    ],
    bbt: {
      unit: "Cel",
      entries: [{ date: "2026-01-01T06:45-05:00", value: 36.45, excluded: true, excludeReason: "poor-sleep" }],
    },
    intervals: [{ kind: "copper-iud", start: "2026-01-01", end: "2026-01-31" }],
  };

  const span = { start: "2026-01-01", end: "2026-01-29", days: 29 };
  const input = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44, 0x55]);
  const sha = new Uint8Array(32).fill(0xab);
  const card = pack({ codec: { sha256: sha }, input });

  const trace: TraceWithPool = {
    bytes: input.length,
    mode: "adaptive",
    poolBytes: 1,
    poolMode: "none",
    poolRawBytes: 0,
    poolStrings: [],
    symbols: [
      { cat: "stringPool", day: -1, what: "empty string pool", cost: 2048 },
      { cat: "header", day: -1, what: "window start 2026-01-01, 29 days", cost: 2048 },
      { cat: "bleeding", day: 0, what: "day 0 bleeding: moderate", cost: 1024 },
      { cat: "bleeding", day: 1, what: "day 1 bleeding: light", cost: 1024 },
      { cat: "bleeding", day: 2, days: 26, what: "days 2–27 bleeding: not recorded", cost: 2048 },
      { cat: "bleeding", day: 28, what: "day 28 bleeding: heavy", cost: 1024 },
      { cat: "symptoms", day: 0, what: "day 0 symptom: SNOMED CT 431416001", cost: 1024 },
      { cat: "times", day: -1, what: "times of day and days with several entries", cost: 512 },
      { cat: "times", day: -1, what: "sleep: 1 further entry", cost: 512 },
      { cat: "times", day: -1, what: "sleep times of day: 1", cost: 512 },
      { cat: "declarations", day: -1, what: "declare custom code", cost: 512 },
    ],
    categories: {
      stringPool: 2048,
      header: 2048,
      bleeding: 5120,
      symptoms: 1024,
      times: 1536,
      declarations: 512,
    },
    modelledBits256: 12288,
    cardBits256: input.length * 2048,
    terminationBits256: 0,
  };

  const spans = cycleSpans(model);
  const gloss = glossary(model);
  const bm = byteMap(trace, input.length, CHECK_BYTES, HASH_CODEC_REF_BYTES);
  const dayCosts = computeDayCosts(trace, span.days);
  const bundleObj = { resourceType: "Bundle", type: "collection", entry: [{ resource: { resourceType: "Observation" } }] };
  const bundleText = JSON.stringify(bundleObj);

  return {
    persona,
    model,
    span,
    modelJsonBytes: new TextEncoder().encode(JSON.stringify(model)).length,
    input,
    card,
    digits: bytesToDigits(card),
    trace,
    bundleBytes: new TextEncoder().encode(bundleText).length,
    bundleText,
    entries: 1,
    encodeMs: 1.2,
    decodeMs: 0.9,
    spans,
    gloss,
    codecBytes: 50000,
    codecImports: 0,
    byteMap: bm,
    dayCosts,
  };
}

describe("web/core/explain/model.ts (pure domain logic)", () => {
  test("parseExplainHash and formatExplainHash round-trip and validate personas", () => {
    const valid = ["copper-iud", "power-tracker", "calendar-only"];
    expect(parseExplainHash("", valid)).toEqual({ persona: DEFAULT_PERSONA, day: null });
    expect(parseExplainHash("#p=power-tracker&day=42", valid)).toEqual({
      persona: "power-tracker",
      day: 42,
    });
    expect(parseExplainHash("#p=unknown-persona&day=5", valid)).toEqual({
      persona: DEFAULT_PERSONA,
      day: 5,
    });
    expect(parseExplainHash("#p=calendar-only&day=notanumber", valid)).toEqual({
      persona: "calendar-only",
      day: null,
    });
    expect(formatExplainHash("power-tracker", 17)).toBe("#p=power-tracker&day=17");
  });

  test("glossParts produces structured segments without HTML escaping or tags", () => {
    const glossMap = new Map<string, string>([
      ["431416001", "Menstrual cramp"],
      ["8310-5", "Body temperature"],
    ]);

    expect(glossParts("plain trace line", glossMap)).toEqual([{ text: "plain trace line" }]);
    expect(glossParts("day 0 symptom: SNOMED CT 431416001 (expected)", glossMap)).toEqual([
      { text: "day 0 symptom: " },
      { text: "SNOMED CT 431416001", gloss: "Menstrual cramp" },
      { text: " (expected)" },
    ]);
    expect(glossParts("LOINC 8310-5 and SNOMED CT 999999999", glossMap)).toEqual([
      { text: "LOINC 8310-5", gloss: "Body temperature" },
      { text: " and SNOMED CT 999999999" },
    ]);
    expect(glossParts("", glossMap)).toEqual([]);
  });

  test("computeDayCosts distributes single-day and multi-day run costs accurately", () => {
    const trace: Trace = {
      bytes: 4,
      mode: "adaptive",
      symbols: [
        { cat: "header", day: -1, what: "header", cost: 2048 },
        { cat: "bleeding", day: 0, what: "day 0", cost: 512 }, // 2.0 bits
        { cat: "symptoms", day: 0, what: "day 0 sym", cost: 256 }, // 1.0 bit
        { cat: "bleeding", day: 1, days: 4, what: "days 1–4 quiet", cost: 1024 }, // 4 bits / 4 = 1.0 bit/day
      ],
      categories: { header: 2048, bleeding: 1536, symptoms: 256 },
      modelledBits256: 3840,
      cardBits256: 8192,
      terminationBits256: 0,
    };

    const costs = computeDayCosts(trace, 6);
    expect(costs).toEqual([3, 1, 1, 1, 1, 0]);
    expect(computeDayCosts(trace, 0)).toEqual([]);
  });

  test("dayFacts and blocksForDay extract recorded entries and whole-card blocks", () => {
    const card = makeSyntheticCard();
    const facts0 = dayFacts(card.model, card.span, card.gloss, 0);
    expect(facts0).toContainEqual(["Bleeding and flow", "moderate"]);
    expect(facts0).toContainEqual(["Sleep", "450 min; 60 min at 14:00-05:00"]);
    expect(facts0).toContainEqual(["Symptoms", "Menstrual cramp"]);
    expect(facts0).toContainEqual(["Basal temperature", "36.45 °C at 06:45-05:00 (excluded: poor-sleep)"]);
    expect(facts0).toContainEqual(["Contraception, pregnancy and breastfeeding", "copper-iud, 2026-01-01–2026-01-31"]);

    const blocks0 = blocksForDay(card.model, card.trace, card.span, card.gloss, 0);
    expect(blocks0.multiLabels).toEqual(["sleep"]);
    expect(blocks0.hasTimed).toBe(true);
    expect(blocks0.symbols.map((s) => s.what)).toEqual([
      "times of day and days with several entries",
      "sleep: 1 further entry",
      "sleep times of day: 1",
    ]);

    const blocks3 = blocksForDay(card.model, card.trace, card.span, card.gloss, 3);
    expect(blocks3).toEqual({ multiLabels: [], hasTimed: false, symbols: [] });
  });

  test("groupCategorySymbols and bestLearningSummary compute trace breakdowns", () => {
    const card = makeSyntheticCard();
    const groups = groupCategorySymbols(card.trace, card.spans, "bleeding");
    expect(groups).toHaveLength(2);
    expect(groups[0]!.key).toBe("cycle 1, days 0–27");
    expect(groups[0]!.items[0]!.runningCost).toBe(1024);
    expect(groups[1]!.key).toBe("cycle 2, days 28–30");
    expect(groups[1]!.items[0]!.runningCost).toBe(5120);

    // Build a trace with >= 9 bleeding facts to trigger learning summary
    const learnTrace: Trace = {
      bytes: 10,
      mode: "adaptive",
      symbols: Array.from({ length: 12 }, (_, i) => ({
        cat: "bleeding",
        day: i,
        what: `day ${i} bleeding: light`,
        cost: i < 4 ? 1024 : 256,
      })),
      categories: { bleeding: 4 * 1024 + 8 * 256 },
      modelledBits256: 6144,
      cardBits256: 20480,
      terminationBits256: 0,
    };
    const summary = bestLearningSummary(learnTrace);
    expect(summary).toContain("In bleeding and flow, 12 recorded days");
    expect(summary).toContain("first third cost 4.0 bits");
    expect(summary).toContain("last third 1.0");
  });

  test("computePrefixTruncationChecks verifies raw codec behavior and card check refusal", () => {
    const card = makeSyntheticCard();
    const sameBundleEnvelope = JSON.stringify({ bundle: JSON.parse(card.bundleText) });
    const checksOk = computePrefixTruncationChecks(
      card.card,
      0,
      sameBundleEnvelope,
      card.bundleText,
      card.entries,
      card.bundleBytes,
    );
    expect(checksOk).toHaveLength(3);
    expect(checksOk[0]).toContain("decodes it without complaint to the same Bundle");
    expect(checksOk[1]).toContain("refused before any codec runs");
    expect(checksOk[2]).toContain("refused before any codec runs");

    const checksRefused = computePrefixTruncationChecks(
      card.card,
      2,
      "",
      card.bundleText,
      card.entries,
      card.bundleBytes,
    );
    expect(checksRefused[0]).toContain("refuses it");
  });
});

describe("web/stores/explain-store.ts (headless Zustand store)", () => {
  test("loads persona, updates hash, runs background checks, and clamps day navigation", async () => {
    const hashes: string[] = [];
    const synth = makeSyntheticCard("copper-iud");
    const ownVocab = makeSyntheticCard("own-vocabulary");
    const calOnly = makeSyntheticCard("calendar-only");

    const store = createExplainStore({
      loadCardImpl: async (p) => (p === "own-vocabulary" ? ownVocab : p === "calendar-only" ? calOnly : synth),
      decodeTruncatedImpl: async () => ({
        status: 0,
        statusName: "OK",
        text: JSON.stringify({ bundle: JSON.parse(synth.bundleText) }),
      }),
      onHashChange: (h) => hashes.push(h),
      hasPersona: () => true,
    });

    await store.getState().loadPersona("copper-iud", 5);
    // Flush microtasks for background prefix check / summaries
    await new Promise((r) => setTimeout(r, 0));

    const s = store.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.card?.persona).toBe("copper-iud");
    expect(s.day).toBe(5);
    expect(s.readyCount).toBe(1);
    expect(s.prefixItems).toHaveLength(3);
    expect(s.ownVocabSummary).toContain("own-vocabulary");
    expect(s.quickExampleData?.persona).toBe("calendar-only");
    expect(hashes).toEqual(["#p=copper-iud&day=5"]);

    store.getState().stepDay(1);
    expect(store.getState().day).toBe(6);
    store.getState().setDay(999);
    expect(store.getState().day).toBe(28);
    store.getState().setDay(-5);
    expect(store.getState().day).toBe(0);
    expect(hashes.at(-1)).toBe("#p=copper-iud&day=0");
  });

  test("handles byteMap interactions: hover, focus, pin, category toggle, string pool, sparkline day", async () => {
    const synth = makeSyntheticCard("copper-iud");
    const store = createExplainStore({
      loadCardImpl: async () => synth,
      decodeTruncatedImpl: async () => ({ status: 2, statusName: "INVALID_INPUT", text: "" }),
      hasPersona: () => false,
    });

    await store.getState().loadPersona("copper-iud", null);

    // Hover & focus
    store.getState().hoverByte(3);
    expect(store.getState().byteMap.hoveredByte).toBe(3);
    store.getState().focusByte(999);
    expect(store.getState().byteMap.focusedByte).toBe(synth.byteMap.bytes.length - 1);

    // Pin & toggle unpin
    store.getState().togglePinByte(0);
    expect(store.getState().byteMap.pinnedByte).toBe(0);
    expect(store.getState().byteMap.activeCategory).toBe("reference");
    expect(store.getState().byteMap.highlightKind).toBe("byte");

    store.getState().togglePinByte(0);
    expect(store.getState().byteMap.pinnedByte).toBeNull();

    // Category highlight toggle
    store.getState().toggleCategory("bleeding");
    expect(store.getState().byteMap.activeCategory).toBe("bleeding");
    expect(store.getState().byteMap.highlightKind).toBe("category");
    store.getState().toggleCategory("bleeding");
    expect(store.getState().byteMap.activeCategory).toBeNull();
    expect(store.getState().byteMap.highlightKind).toBe("none");

    // String pool highlight pins first stringPool byte
    store.getState().highlightStringPool();
    expect(store.getState().byteMap.activeCategory).toBe("stringPool");
    expect(store.getState().byteMap.pinnedByte).toBe(HASH_CODEC_REF_BYTES);

    // Sparkline hover & pin day
    store.getState().hoverDay(0);
    expect(store.getState().byteMap.hoveredDay).toBe(0);
    store.getState().togglePinDay(0);
    expect(store.getState().byteMap.pinnedDay).toBe(0);
    expect(store.getState().byteMap.highlightKind).toBe("day");
    expect(store.getState().byteMap.pinnedByte).not.toBeNull();

    store.getState().togglePinDay(0);
    expect(store.getState().byteMap.pinnedDay).toBeNull();
  });

  test("handles Section 11 pagination and stale async load cancellation", async () => {
    const cardA = makeSyntheticCard("copper-iud");
    const cardB = makeSyntheticCard("power-tracker");
    let resolveA!: (c: ExplainCard) => void;
    const promiseA = new Promise<ExplainCard>((r) => {
      resolveA = r;
    });

    const store = createExplainStore({
      loadCardImpl: async (p) => (p === "copper-iud" ? promiseA : cardB),
      decodeTruncatedImpl: async () => ({ status: 2, statusName: "INVALID_INPUT", text: "" }),
      hasPersona: () => false,
    });

    const p1 = store.getState().loadPersona("copper-iud");
    const p2 = store.getState().loadPersona("power-tracker");
    await p2;
    resolveA(cardA);
    await p1;

    // Stale cardA must not overwrite cardB
    expect(store.getState().card?.persona).toBe("power-tracker");
    expect(store.getState().readyCount).toBe(1);

    // Pagination for Section 11
    expect(store.getState().allShownCount).toBe(0);
    store.getState().ensureAllSymbolsOpened();
    expect(store.getState().allShownCount).toBe(
      Math.min(cardB.trace.symbols.length, ALL_SYMBOLS_PAGE),
    );
  });

  test("captures load errors cleanly", async () => {
    const store = createExplainStore({
      loadCardImpl: async () => {
        throw new Error("WASM load failed");
      },
      hasPersona: () => false,
    });

    await store.getState().loadPersona("copper-iud");
    expect(store.getState().loading).toBe(false);
    expect(store.getState().error).toBe("WASM load failed");
  });
});
