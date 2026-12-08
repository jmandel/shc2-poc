/**
 * web/stores/explain-store.ts — Headless Zustand store for "How a card is packed".
 *
 * Zero DOM or React mounting required for unit tests (`createExplainStore(deps)`).
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { datedSpan } from "../../codecs/cycle-log/model-lib.ts";
import { CHECK_BYTES, pack } from "../../src/card.ts";
import { bytesToDigits } from "../../src/transport.ts";
import { byteMap, HASH_CODEC_REF_BYTES } from "../site/shared/bytemap.ts";
import { decodeInput, traceInput } from "../site/shared/codec.ts";
import { PERSONA_LIST, personaModel } from "../site/shared/personas.ts";
import {
  CODEC_SHA256,
  encodeCard,
  loadModules,
  unwrapDecodedBundleText,
  type Modules,
} from "../site/shared/runtime.ts";
import { cycleSpans, glossary, parseTrace } from "../site/shared/trace.ts";
import {
  ALL_SYMBOLS_PAGE,
  bytesForDay,
  clampDay,
  computeDayCosts,
  computePrefixTruncationChecks,
  DEFAULT_PERSONA,
  formatExplainHash,
  ownVocabDeclarationText,
  quickExampleFromCard,
  resolveInitialDay,
  type ExplainCard,
  type QuickExampleData,
  type TraceWithPool,
} from "../core/explain/model.ts";

const utf8 = new TextEncoder();

export type ByteMapHighlightKind = "none" | "category" | "day" | "byte";

export interface ByteMapInteractionState {
  hoveredByte: number | null;
  focusedByte: number;
  pinnedByte: number | null;
  hoveredDay: number | null;
  pinnedDay: number | null;
  activeCategory: string | null;
  highlightKind: ByteMapHighlightKind;
}

export const INITIAL_BYTE_MAP_STATE: ByteMapInteractionState = {
  hoveredByte: null,
  focusedByte: 0,
  pinnedByte: null,
  hoveredDay: null,
  pinnedDay: null,
  activeCategory: null,
  highlightKind: "none",
};

export interface TruncatedDecodeResult {
  status: number;
  statusName: string;
  text: string;
}

export interface ExplainRuntimeDeps {
  loadCardImpl?: (persona: string) => Promise<ExplainCard>;
  decodeTruncatedImpl?: (inputWithoutLastByte: Uint8Array) => Promise<TruncatedDecodeResult>;
  onHashChange?: (hash: string) => void;
  hasPersona?: (persona: string) => boolean;
}

export interface ExplainStoreState {
  persona: string;
  day: number;
  card: ExplainCard | null;
  loading: boolean;
  error: string | null;
  prefixItems: string[];
  ownVocabSummary: string | null;
  quickExampleData: QuickExampleData | null;
  allShownCount: number;
  byteMap: ByteMapInteractionState;
  readyCount: number;

  loadPersona: (persona: string, requestedDay?: number | null) => Promise<void>;
  setDay: (day: number) => void;
  stepDay: (delta: number) => void;
  ensureAllSymbolsOpened: () => void;
  showMoreSymbols: (pageSize?: number) => void;
  hoverByte: (offset: number | null) => void;
  focusByte: (offset: number) => void;
  pinByte: (offset: number) => void;
  togglePinByte: (offset: number) => void;
  unpinByte: () => void;
  toggleCategory: (cat: string) => void;
  setActiveCategory: (cat: string | null) => void;
  highlightStringPool: () => void;
  hoverDay: (day: number | null) => void;
  togglePinDay: (day: number) => void;
  setPinnedDay: (day: number | null, pinFirstByte?: boolean) => void;
  resetByteMap: () => void;
  setError: (message: string | null) => void;
}

let cachedModsPromise: Promise<Modules> | null = null;
function getModules(): Promise<Modules> {
  if (!cachedModsPromise) {
    cachedModsPromise = loadModules().catch((err) => {
      cachedModsPromise = null;
      throw err;
    });
  }
  return cachedModsPromise;
}

async function defaultLoadCard(persona: string): Promise<ExplainCard> {
  const mods = await getModules();
  const model = await personaModel(persona);
  const json = JSON.stringify(model);
  const enc = await encodeCard(mods.codec, model);
  if (enc.status !== 0) {
    throw new Error(`The encoder refused ${persona} (${enc.statusName}): ${enc.text}`);
  }
  const dec = await decodeInput(mods.codec, enc.bytes);
  if (dec.status !== 0) {
    throw new Error(`The codec could not decode its own card (${dec.statusName}): ${dec.text}`);
  }
  const tr = await traceInput(mods.tools, enc.bytes);
  if (tr.status !== 0) {
    throw new Error(`The trace failed (${tr.statusName}): ${tr.text}`);
  }
  const card = pack({ codec: { sha256: CODEC_SHA256 }, input: enc.bytes });
  const bundleText = unwrapDecodedBundleText(dec.text);
  const trace = parseTrace(tr.text) as TraceWithPool;
  const span = datedSpan(model);
  const spans = cycleSpans(model);
  const gloss = glossary(model);
  const computedByteMap = byteMap(trace, enc.bytes.length, CHECK_BYTES, HASH_CODEC_REF_BYTES);
  const dayCosts = computeDayCosts(trace, span?.days ?? 0);

  return {
    persona,
    model,
    span,
    modelJsonBytes: utf8.encode(json).length,
    input: enc.bytes,
    card,
    digits: bytesToDigits(card),
    trace,
    bundleBytes: utf8.encode(bundleText).length,
    bundleText,
    entries: (JSON.parse(bundleText).entry as unknown[]).length,
    encodeMs: enc.ms,
    decodeMs: dec.ms,
    spans,
    gloss,
    codecBytes: mods.codecBytes,
    codecImports: mods.codecImports,
    byteMap: computedByteMap,
    dayCosts,
  };
}

async function defaultDecodeTruncated(inputSlice: Uint8Array): Promise<TruncatedDecodeResult> {
  const mods = await getModules();
  const r = await decodeInput(mods.codec, inputSlice);
  return { status: r.status, statusName: r.statusName, text: r.text };
}

export function createExplainStore(deps: ExplainRuntimeDeps = {}) {
  const loadCardFn = deps.loadCardImpl ?? defaultLoadCard;
  const decodeTruncatedFn = deps.decodeTruncatedImpl ?? defaultDecodeTruncated;
  const hasPersonaFn = deps.hasPersona ?? ((name: string) => PERSONA_LIST.some((p) => p.name === name));

  let loadSeq = 0;
  let cachedOwnVocabSummary: string | null = null;
  let cachedQuickExample: QuickExampleData | null = null;
  let ownVocabInFlight: Promise<string | null> | null = null;
  let quickExampleInFlight: Promise<QuickExampleData | null> | null = null;

  return createStore<ExplainStoreState>((set, get) => ({
    persona: DEFAULT_PERSONA,
    day: 0,
    card: null,
    loading: false,
    error: null,
    prefixItems: [],
    ownVocabSummary: null,
    quickExampleData: null,
    allShownCount: 0,
    byteMap: { ...INITIAL_BYTE_MAP_STATE },
    readyCount: 0,

    loadPersona: async (persona, requestedDay = null) => {
      const seq = ++loadSeq;
      set({
        persona,
        loading: true,
        error: null,
        prefixItems: [],
        allShownCount: 0,
        byteMap: { ...INITIAL_BYTE_MAP_STATE },
      });

      let loaded: ExplainCard;
      try {
        loaded = await loadCardFn(persona);
      } catch (e) {
        if (seq !== loadSeq) return;
        set({
          loading: false,
          error: (e as Error).message,
        });
        return;
      }

      if (seq !== loadSeq) return;

      const day = resolveInitialDay(loaded.spans, loaded.span, requestedDay);
      const nextReady = get().readyCount + 1;

      if (persona === "own-vocabulary" && cachedOwnVocabSummary == null) {
        cachedOwnVocabSummary = ownVocabDeclarationText(loaded);
      }
      if (persona === "calendar-only" && cachedQuickExample == null) {
        cachedQuickExample = quickExampleFromCard(loaded);
      }

      set({
        persona,
        day,
        card: loaded,
        loading: false,
        error: null,
        prefixItems: [],
        ownVocabSummary: cachedOwnVocabSummary,
        quickExampleData: cachedQuickExample,
        allShownCount: 0,
        byteMap: { ...INITIAL_BYTE_MAP_STATE },
        readyCount: nextReady,
      });

      deps.onHashChange?.(formatExplainHash(persona, day));

      // Background: prefix truncation proof on the loaded card
      void decodeTruncatedFn(loaded.input.slice(0, -1))
        .then((r) => {
          if (seq !== loadSeq) return;
          const items = computePrefixTruncationChecks(
            loaded.card,
            r.status,
            r.text,
            loaded.bundleText,
            loaded.entries,
            loaded.bundleBytes,
            r.statusName,
            loaded.input.length,
          );
          set({ prefixItems: items });
        })
        .catch(() => {
          // Non-fatal auxiliary check
        });

      // Background: own-vocabulary declaration summary (cached once computed)
      if (cachedOwnVocabSummary == null && hasPersonaFn("own-vocabulary")) {
        if (!ownVocabInFlight) {
          ownVocabInFlight = loadCardFn("own-vocabulary")
            .then((other) => {
              cachedOwnVocabSummary = ownVocabDeclarationText(other);
              return cachedOwnVocabSummary;
            })
            .catch(() => null)
            .finally(() => {
              ownVocabInFlight = null;
            });
        }
        void ownVocabInFlight.then((summary) => {
          if (summary != null && seq === loadSeq) {
            set({ ownVocabSummary: summary });
          }
        });
      }

      // Background: calendar-only bedrock quick example (cached once computed)
      if (cachedQuickExample == null && hasPersonaFn("calendar-only")) {
        if (!quickExampleInFlight) {
          quickExampleInFlight = loadCardFn("calendar-only")
            .then((c) => {
              cachedQuickExample = quickExampleFromCard(c);
              return cachedQuickExample;
            })
            .catch(() => null)
            .finally(() => {
              quickExampleInFlight = null;
            });
        }
        void quickExampleInFlight.then((data) => {
          if (data != null && seq === loadSeq) {
            set({ quickExampleData: data });
          }
        });
      }
    },

    setDay: (requested) => {
      const { card, persona } = get();
      if (!card) return;
      const d = clampDay(requested, card.span);
      set({ day: d });
      deps.onHashChange?.(formatExplainHash(persona, d));
    },

    stepDay: (delta) => {
      const { day } = get();
      get().setDay(day + delta);
    },

    ensureAllSymbolsOpened: () => {
      const { allShownCount, card } = get();
      if (!card || allShownCount > 0) return;
      set({ allShownCount: Math.min(card.trace.symbols.length, ALL_SYMBOLS_PAGE) });
    },

    showMoreSymbols: (pageSize = ALL_SYMBOLS_PAGE) => {
      const { allShownCount, card } = get();
      if (!card) return;
      set({
        allShownCount: Math.min(card.trace.symbols.length, allShownCount + pageSize),
      });
    },

    hoverByte: (offset) => {
      const { card, byteMap: bm } = get();
      if (!card) return;
      if (offset != null && (offset < 0 || offset >= card.byteMap.bytes.length)) return;
      if (bm.hoveredByte === offset) return;
      set({ byteMap: { ...bm, hoveredByte: offset } });
    },

    focusByte: (offset) => {
      const { card, byteMap: bm } = get();
      if (!card || card.byteMap.bytes.length === 0) return;
      const clamped = Math.max(0, Math.min(card.byteMap.bytes.length - 1, Math.round(offset)));
      set({
        byteMap: {
          ...bm,
          focusedByte: clamped,
          hoveredByte: clamped,
        },
      });
    },

    pinByte: (offset) => {
      const { card, byteMap: bm } = get();
      if (!card || offset < 0 || offset >= card.byteMap.bytes.length) return;
      const cat = card.byteMap.bytes[offset]!.cat;
      set({
        byteMap: {
          ...bm,
          focusedByte: offset,
          hoveredByte: offset,
          pinnedByte: offset,
          activeCategory: cat,
          highlightKind: "byte",
        },
      });
    },

    togglePinByte: (offset) => {
      const { byteMap: bm } = get();
      if (bm.pinnedByte === offset) {
        get().unpinByte();
      } else {
        get().pinByte(offset);
      }
    },

    unpinByte: () => {
      const { byteMap: bm } = get();
      if (bm.pinnedByte == null) return;
      set({
        byteMap: {
          ...bm,
          pinnedByte: null,
          highlightKind: bm.pinnedDay != null ? "day" : bm.activeCategory ? "category" : "none",
        },
      });
    },

    toggleCategory: (cat) => {
      const { byteMap: bm } = get();
      const next = bm.activeCategory === cat ? null : cat;
      set({
        byteMap: {
          ...bm,
          activeCategory: next,
          highlightKind: next ? "category" : bm.pinnedDay != null ? "day" : "none",
        },
      });
    },

    setActiveCategory: (cat) => {
      const { byteMap: bm } = get();
      if (bm.activeCategory === cat) return;
      set({
        byteMap: {
          ...bm,
          activeCategory: cat,
          highlightKind: cat ? "category" : bm.pinnedDay != null ? "day" : "none",
        },
      });
    },

    highlightStringPool: () => {
      const { card, byteMap: bm } = get();
      if (!card) return;
      if (card.byteMap.poolBytes > 0) {
        const poolStart = card.byteMap.codecRefBytes;
        set({
          byteMap: {
            ...bm,
            activeCategory: "stringPool",
            pinnedByte: poolStart,
            focusedByte: poolStart,
            hoveredByte: poolStart,
            highlightKind: "byte",
          },
        });
      } else {
        set({
          byteMap: {
            ...bm,
            activeCategory: "stringPool",
            highlightKind: "category",
          },
        });
      }
    },

    hoverDay: (day) => {
      const { card, byteMap: bm } = get();
      if (!card) return;
      const days = card.span?.days ?? 0;
      const valid = day != null && day >= 0 && day < days ? Math.floor(day) : null;
      if (bm.hoveredDay === valid) return;
      set({
        byteMap: {
          ...bm,
          hoveredDay: valid,
        },
      });
    },

    togglePinDay: (day) => {
      const { byteMap: bm } = get();
      if (bm.pinnedDay === day) {
        get().setPinnedDay(null, false);
      } else {
        get().setPinnedDay(day, true);
      }
    },

    setPinnedDay: (day, pinFirstByte = false) => {
      const { card, byteMap: bm } = get();
      if (!card) return;
      const days = card.span?.days ?? 0;
      if (day == null || day < 0 || day >= days) {
        set({
          byteMap: {
            ...bm,
            pinnedDay: null,
            hoveredDay: null,
            highlightKind: bm.pinnedByte != null ? "byte" : bm.activeCategory ? "category" : "none",
          },
        });
        return;
      }
      const d = Math.floor(day);
      if (pinFirstByte) {
        const offs = bytesForDay(card.byteMap, d);
        if (offs.length > 0) {
          const first = offs[0]!;
          const cat = card.byteMap.bytes[first]!.cat;
          set({
            byteMap: {
              ...bm,
              pinnedDay: d,
              hoveredDay: d,
              pinnedByte: first,
              focusedByte: first,
              hoveredByte: first,
              activeCategory: cat,
              highlightKind: "day",
            },
          });
          return;
        }
      }
      set({
        byteMap: {
          ...bm,
          pinnedDay: d,
          hoveredDay: d,
          highlightKind: "day",
        },
      });
    },

    resetByteMap: () => {
      set({ byteMap: { ...INITIAL_BYTE_MAP_STATE } });
    },

    setError: (message) => {
      set({ error: message, loading: false });
    },
  }));
}

export const explainStore = createExplainStore({
  onHashChange: (hash) => {
    if (typeof history !== "undefined" && typeof location !== "undefined") {
      history.replaceState(null, "", hash);
    }
  },
});

export function useExplainStore<T>(selector: (state: ExplainStoreState) => T): T {
  return useStore(explainStore, selector);
}
