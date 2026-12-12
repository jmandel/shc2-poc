/**
 * web/stores/compose-store.ts — Headless Zustand store for the Card Composer.
 *
 * Zero React mounting or DOM required for unit tests (`createComposeStore()`).
 * Browser runtime supplies URL helpers and demo-storage counts via `ComposeRuntimeEnv`.
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { bundleJson } from "../../src/bundle-json.ts";
import type { Mode } from "../../src/card-shape.ts";
import {
  clearDemoStorage,
  countDemoStorage,
  type ComposeHandoffPayload,
} from "../site/shared/demo-store.ts";
import { createSelectionClient } from "../core/compose/selection-client.ts";
import { composeCard, ComposePipelineError } from "../core/compose/pipeline.ts";
import {
  setUse,
  effectiveLinkMode,
  applyEmbeddedShlinkToState,
  applyHandoffToState,
  applyPresetSelection,
  computeJsonDirty,
  createInitialState,
  findDomainPreset,
  findShlTarget,
  resetCurrentPreset,
  type CardAuthType,
  type ComposerState,
  type LinkMode,
} from "../core/compose/state.ts";

export interface ComposeRuntimeEnv {
  siteRootUrl: () => string;
  viewRootUrl: () => string;
  baseHref: () => string;
  fetchImpl?: typeof fetch;
  /** Disable automatic async WASM recompute (useful for synchronous state-transition unit tests). */
  autoRecompute?: boolean;
}

export interface DemoStorageCounts {
  buckets: number;
  shls: number;
  total: number;
}

export interface ComposeStoreState extends ComposerState {
  jsonOpen: boolean;
  demoStorageCounts: DemoStorageCounts;
  copyFeedback: string;

  /* Actions */
  initFromParams: (opts: {
    fromParam?: string | null;
    codecParam?: string;
    sampleParam?: string;
    handoff?: ComposeHandoffPayload | null;
  }) => Promise<void>;
  selectPreset: (presetId: string) => void;
  setMerkleManifestDomain: (domain: string) => void;
  setCardUse: (use: string) => void;
  setMode: (mode: Mode) => void;
  setOrder: (order: ComposerState["order"]) => void;
  setRecipe: (recipe: number | null) => void;
  setJsonText: (jsonText: string, immediate?: boolean) => void;
  setJsonOpen: (open: boolean) => void;
  resetPreset: () => void;
  setLinkMode: (mode: LinkMode) => void;
  setShlTargetId: (targetId: string) => void;
  setShlLabel: (label: string, immediate?: boolean) => void;
  setBindLocalShl: (bind: boolean) => void;
  setAuthType: (authType: CardAuthType) => void;
  setHashListRevoked: (revoked: boolean) => void;
  rotateHashListSalt: () => void;
  dismissHandoff: () => void;
  clearLocalDemoStorage: () => void;
  setCopyFeedback: (msg: string) => void;
  recompute: () => Promise<void>;
}

const defaultEnv: ComposeRuntimeEnv = {
  siteRootUrl: () =>
    typeof location !== "undefined"
      ? new URL("../", location.href).href.replace(/#.*$/, "")
      : "https://lab.smarthealth.cards/",
  viewRootUrl: () =>
    typeof location !== "undefined"
      ? new URL("../view/", location.href).href.replace(/#.*$/, "")
      : "https://lab.smarthealth.cards/view/",
  baseHref: () =>
    typeof location !== "undefined" ? location.href : "https://lab.smarthealth.cards/compose/",
  autoRecompute: true,
};

function cloneComposerFields(s: ComposerState): ComposerState {
  return {
    presetId: s.presetId,
    merkleManifestDomain: s.merkleManifestDomain,
    cardUse: s.cardUse,
    mode: s.mode,
    recipe: s.recipe,
    order: s.order,
    jsonText: s.jsonText,
    jsonDirty: s.jsonDirty,
    jsonError: s.jsonError,
    linkMode: s.linkMode,
    shlTargetId: s.shlTargetId,
    shlTargetCustomized: s.shlTargetCustomized,
    shlLabel: s.shlLabel,
    shlLabelCustomized: s.shlLabelCustomized,
    bindLocalShl: s.bindLocalShl,
    authType: s.authType,
    hashListSalt: s.hashListSalt,
    hashListRevoked: s.hashListRevoked,
    codecBusy: s.codecBusy,
    signingBusy: s.signingBusy,
    signingError: s.signingError,
    clearMessage: s.clearMessage,
    handoffBanner: s.handoffBanner,
    loadedExternalSample: s.loadedExternalSample,
    pendingExternalSample: s.pendingExternalSample,
    openJsonOnMount: s.openJsonOnMount,
    output: s.output,
  };
}

export function createComposeStore(envOverrides?: Partial<ComposeRuntimeEnv>) {
  const env: ComposeRuntimeEnv = { ...defaultEnv, ...envOverrides };
  const selection = createSelectionClient();
  let recomputeSeq = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleRecompute = (fn: () => Promise<void>, delayMs = 0) => {
    if (!env.autoRecompute) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (delayMs <= 0) {
      void fn();
    } else {
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void fn();
      }, delayMs);
    }
  };

  return createStore<ComposeStoreState>((set, get) => {
    const triggerRecompute = (delayMs = 0) => {
      scheduleRecompute(() => get().recompute(), delayMs);
    };

    const hydratePendingExternalSample = async () => {
      const cur = get();
      const req = cur.pendingExternalSample;
      if (!req) return;
      const dom = findDomainPreset(cur.presetId);
      if (!dom || dom.codecName !== req.codec) return;

      try {
        const fetchFn = env.fetchImpl ?? fetch;
        const res = await fetchFn(
          new URL(
            `../codecs/${encodeURIComponent(req.codec)}/examples/${encodeURIComponent(req.sample)}.card.json`,
            env.baseHref(),
          ).href,
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        const parsed = JSON.parse(text);
        if (get().pendingExternalSample !== req) return;
        const next = cloneComposerFields(get());
        next.jsonText = bundleJson(text, true);
        next.jsonDirty = true;
        next.loadedExternalSample = req;
        next.pendingExternalSample = null;
        if (parsed?.shlink?.url) {
          applyEmbeddedShlinkToState(next, parsed.shlink);
        }
        next.handoffBanner = `Loaded ${req.title || req.sample} (${req.codec}). Edit the source or choose how to share it.`;
        next.recipe = null;
        next.order = null;
        set(next);
        if (env.autoRecompute) await get().recompute();
      } catch {
        if (get().pendingExternalSample !== req) return;
        set({
          pendingExternalSample: null,
          handoffBanner: null,
          jsonError: `Could not load ${req.codec}/${req.sample}. Choose a sample or paste a Bundle.`,
          jsonOpen: true,
        });
      }
    };

    return {
      ...createInitialState(),
      jsonOpen: false,
      demoStorageCounts: countDemoStorage(),
      copyFeedback: "",

      initFromParams: async (opts) => {
        const next = cloneComposerFields(get());
        applyHandoffToState(next, opts);
        // A pending sample must not expose the default example for signing.
        if (next.pendingExternalSample) {
          next.jsonText = "";
          next.jsonDirty = true;
          next.output = null;
        }
        set({ ...next, jsonOpen: next.openJsonOnMount, demoStorageCounts: countDemoStorage() });
        if (next.pendingExternalSample) {
          await hydratePendingExternalSample();
        } else if (env.autoRecompute) {
          await get().recompute();
        }
      },

      selectPreset: (presetId) => {
        const next = cloneComposerFields(get());
        const { openJson } = applyPresetSelection(next, presetId);
        set({ ...next, jsonOpen: openJson });
        scheduleRecompute(() => get().recompute(), 0);
      },

      setMerkleManifestDomain: (merkleManifestDomain) => {
        set({ merkleManifestDomain });
        triggerRecompute(0);
      },

      setCardUse: (use) => {
        const next = cloneComposerFields(get());
        setUse(next, use);
        set(next);
        triggerRecompute();
      },
      setMode: (mode) => {
        set({ mode });
        triggerRecompute();
      },
      setOrder: (order) => {
        set({ order, recipe: null });
        triggerRecompute();
      },
      setRecipe: (recipe) => {
        set({ recipe });
        triggerRecompute();
      },

      setJsonText: (jsonText, immediate = false) => {
        const next = cloneComposerFields(get());
        next.jsonText = jsonText;
        // A sample arriving from Viewer must never overwrite an issuer edit.
        if (next.pendingExternalSample) {
          next.pendingExternalSample = null;
          next.handoffBanner = null;
        }
        // A pending encode must never republish an old QR during the edit debounce.
        recomputeSeq++;
        selection.clear();
        next.output = null;
        next.jsonError = null;
        next.signingError = null;
        next.codecBusy = null;
        next.signingBusy = false;
        next.recipe = null;
        next.order = null;
        next.jsonDirty = computeJsonDirty(next.presetId, next.jsonText);
        set(next);
        scheduleRecompute(() => get().recompute(), immediate ? 0 : 180);
      },

      setJsonOpen: (open) => set({ jsonOpen: open }),

      resetPreset: () => {
        const next = cloneComposerFields(get());
        if (!resetCurrentPreset(next)) return;
        set(next);
        scheduleRecompute(() => get().recompute(), 0);
      },

      setLinkMode: (mode) => {
        set({ linkMode: mode });
        triggerRecompute();
      },

      setShlTargetId: (targetId) => {
        const cur = get();
        const t = findShlTarget(targetId);
        const keepCustomLabel = cur.shlLabelCustomized && cur.shlLabel.trim().length > 0;
        set({
          shlTargetId: targetId,
          shlTargetCustomized: true,
          shlLabel: keepCustomLabel ? cur.shlLabel : t.label,
          shlLabelCustomized: keepCustomLabel,
        });
        triggerRecompute(0);
      },

      setShlLabel: (label, immediate = false) => {
        const curTarget = findShlTarget(get().shlTargetId);
        // Hide the previous QR immediately, including during label debounce.
        recomputeSeq++;
        set({
          output: null,
          shlLabel: label,
          shlLabelCustomized: label.trim() !== "" && label !== curTarget.label,
        });
        triggerRecompute(immediate ? 0 : 120);
      },

      setBindLocalShl: (bind) => {
        set({ bindLocalShl: bind });
        triggerRecompute(0);
      },

      setAuthType: (authType) => {
        set({ authType });
        scheduleRecompute(() => get().recompute(), 0);
      },

      setHashListRevoked: (revoked) => {
        set({ hashListRevoked: revoked });
        scheduleRecompute(() => get().recompute(), 0);
      },

      rotateHashListSalt: () => {
        set({ hashListSalt: crypto.getRandomValues(new Uint8Array(16)) });
        scheduleRecompute(() => get().recompute(), 0);
      },

      dismissHandoff: () => set({ handoffBanner: null }),

      clearLocalDemoStorage: () => {
        const cleared = clearDemoStorage();
        const cur = get();
        const nextOutput = cur.output
          ? {
              ...cur.output,
              bucket: cur.output.bucket ? { ...cur.output.bucket, publishedLocal: false } : null,
              linkedRecord: cur.output.linkedRecord
                ? { ...cur.output.linkedRecord, publishedLocal: false }
                : null,
            }
          : null;
        set({
          output: nextOutput,
          demoStorageCounts: countDemoStorage(),
          clearMessage:
            cleared > 0
              ? `Cleared ${cleared} ${cleared === 1 ? "entry" : "entries"}.`
              : "Already empty.",
        });
      },

      setCopyFeedback: (msg) => {
        if (copyTimer) clearTimeout(copyTimer);
        set({ copyFeedback: msg });
        if (msg) {
          copyTimer = setTimeout(() => {
            copyTimer = null;
            set({ copyFeedback: "" });
          }, 2500);
        }
      },

      recompute: async () => {
        const seq = ++recomputeSeq;
        if (get().pendingExternalSample) return;
        if (effectiveLinkMode(get()) === "link-only") selection.clear();
        set({ output: null, jsonError: null, signingError: null, clearMessage: null });

        try {
          const output = await composeCard({
            check: selection.check,
            state: get(),
            siteRootUrl: env.siteRootUrl(),
            viewRootUrl: env.viewRootUrl(),
            baseHref: env.baseHref(),
            isStale: () => seq !== recomputeSeq,
            onCodecBusy: (msg) => { if (seq === recomputeSeq) set({ codecBusy: msg }); },
            onSigningStart: () => { if (seq === recomputeSeq) set({ signingBusy: true }); },
          });
          if (!output || seq !== recomputeSeq) return;
          set({
            signingBusy: false,
            codecBusy: null,
            output,
            demoStorageCounts: countDemoStorage(),
          });
        } catch (e) {
          if (seq !== recomputeSeq) return;
          if (e instanceof ComposePipelineError && e.phase === "signing") {
            set({ codecBusy: null, signingBusy: false, signingError: e.message });
          } else {
            set({ codecBusy: null, signingBusy: false, jsonError: (e as Error).message });
          }
        }
      },
    };
  });
}

export const composeStore = createComposeStore();

export function useComposeStore<T>(selector: (state: ComposeStoreState) => T): T {
  return useStore(composeStore, selector);
}
