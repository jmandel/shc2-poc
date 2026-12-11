/**
 * web/stores/compose-store.ts — Headless Zustand store for the Card Composer.
 *
 * Zero React mounting or DOM required for unit tests (`createComposeStore()`).
 * Browser runtime supplies URL helpers and demo-storage counts via `ComposeRuntimeEnv`.
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { SCHEME } from "../../src/transport.ts";
import {
  clearDemoStorage,
  countDemoStorage,
  type ComposeHandoffPayload,
} from "../site/shared/demo-store.ts";
import { getBudgetStepsForCodec, type BudgetTarget } from "../core/compose/budget.ts";
import {
  applyBudgetFit,
  composeCard,
  ComposePipelineError,
  FROM_BUNDLE_PROCESSORS,
} from "../core/compose/pipeline.ts";
import { DOMAIN_PRESETS } from "../core/compose/presets.ts";
import {
  activeCodecName,
  applyEmbeddedShlinkToState,
  applyHandoffToState,
  applyPresetSelection,
  applyProjectionResult,
  clearBudgetFields,
  computeJsonDirty,
  createInitialState,
  effectiveLinkMode,
  findDomainPreset,
  findShlTarget,
  isBudgetActive,
  maybeSyncDefaultTargetForPreset,
  resetCurrentPreset,
  revertProjectionToFhir,
  type CardAuthType,
  type ComposerState,
  type EncodingEngine,
  type LinkMode,
  type PrepareMode,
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
  setEncodingEngine: (engine: EncodingEngine) => void;
  setMerkleManifestDomain: (domain: string) => void;
  setPrepareMode: (mode: PrepareMode) => void;
  setPreserveIds: (preserveIds: boolean) => void;
  setStripEmptyMeta: (strip: boolean) => void;
  setStripGeneratedNarratives: (strip: boolean) => void;
  setJsonText: (jsonText: string, immediate?: boolean) => void;
  setJsonOpen: (open: boolean) => void;
  resetPreset: () => void;
  projectToDomain: (codecName: string) => void;
  revertProjection: () => void;
  setBudgetTarget: (target: BudgetTarget) => void;
  toggleBudgetStep: (stepId: string, checked: boolean) => void;
  resetBudget: () => void;
  setBudgetStepsOpen: (open: boolean) => void;
  setLinkMode: (mode: LinkMode) => void;
  setShlTargetId: (targetId: string) => void;
  setShlLabel: (label: string, immediate?: boolean) => void;
  setBindLocalShl: (bind: boolean) => void;
  attachShlinkForBudget: () => void;
  setAuthType: (authType: CardAuthType) => void;
  setHashListRevoked: (revoked: boolean) => void;
  rotateHashListSalt: () => void;
  dismissHandoff: () => void;
  clearLocalDemoStorage: () => void;
  setCopyFeedback: (msg: string) => void;
  applyBudgetAndRecompute: () => Promise<void>;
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
    encodingEngine: s.encodingEngine,
    merkleManifestDomain: s.merkleManifestDomain,
    prepareMode: s.prepareMode,
    preserveIds: s.preserveIds,
    stripEmptyMeta: s.stripEmptyMeta,
    stripGeneratedNarratives: s.stripGeneratedNarratives,
    originalJsonText: s.originalJsonText,
    jsonText: s.jsonText,
    jsonDirty: s.jsonDirty,
    jsonError: s.jsonError,
    budgetTarget: s.budgetTarget,
    budgetMode: s.budgetMode,
    budgetManualStepIds: [...s.budgetManualStepIds],
    budgetResult: s.budgetResult,
    budgetBusy: s.budgetBusy,
    budgetError: s.budgetError,
    budgetStepsOpen: s.budgetStepsOpen,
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
    projectionResult: s.projectionResult,
    projectedFromFhirJson: s.projectedFromFhirJson,
    openJsonOnMount: s.openJsonOnMount,
    output: s.output,
  };
}

export function createComposeStore(envOverrides?: Partial<ComposeRuntimeEnv>) {
  const env: ComposeRuntimeEnv = { ...defaultEnv, ...envOverrides };
  let budgetSeq = 0;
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
      if (isBudgetActive(get())) {
        scheduleRecompute(() => get().applyBudgetAndRecompute(), delayMs);
      } else {
        scheduleRecompute(() => get().recompute(), delayMs);
      }
    };

    const hydratePendingExternalSample = async () => {
      const cur = get();
      const req = cur.pendingExternalSample;
      if (!req) return;
      set({ pendingExternalSample: null });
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
        const parsed = await res.json();
        if (findDomainPreset(get().presetId)?.codecName !== req.codec) return;
        const next = cloneComposerFields(get());
        const pretty = JSON.stringify(parsed, null, 2);
        next.originalJsonText = pretty;
        next.jsonText = pretty;
        next.jsonDirty = true;
        next.loadedExternalSample = req;
        if (parsed?.shlink?.url) {
          applyEmbeddedShlinkToState(next, parsed.shlink);
        }
        next.handoffBanner = `Loaded from Viewer: ${req.title || req.sample} (${req.codec}) — ready to edit, trim to fit a QR code, link a record, or sign.`;
        budgetSeq++;
        clearBudgetFields(next, false);
        set(next);
        if (env.autoRecompute) await get().recompute();
      } catch {
        if (findDomainPreset(get().presetId)?.codecName !== req.codec) return;
        set({
          handoffBanner: `Opened ${dom.codecName} (${dom.sampleName}) from Viewer — edit the JSON, attach a linked record, or sign locally.`,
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
        set({ ...next, jsonOpen: next.openJsonOnMount, demoStorageCounts: countDemoStorage() });
        if (next.pendingExternalSample) {
          await hydratePendingExternalSample();
        } else if (env.autoRecompute) {
          await get().recompute();
        }
      },

      selectPreset: (presetId) => {
        budgetSeq++;
        const next = cloneComposerFields(get());
        const { openJson } = applyPresetSelection(next, presetId);
        set({ ...next, jsonOpen: openJson });
        scheduleRecompute(() => get().recompute(), 0);
      },

      setEncodingEngine: (encodingEngine) => {
        set({ encodingEngine });
        triggerRecompute(0);
      },

      setMerkleManifestDomain: (merkleManifestDomain) => {
        set({ merkleManifestDomain, encodingEngine: "merkle" });
        triggerRecompute(0);
      },

      setPrepareMode: (prepareMode) => {
        set({
          prepareMode,
          preserveIds: prepareMode === "verbatim",
          stripEmptyMeta: prepareMode === "prepared",
          stripGeneratedNarratives: prepareMode === "prepared",
        });
        triggerRecompute(0);
      },

      setPreserveIds: (preserveIds) => {
        set((s) => ({
          preserveIds,
          prepareMode:
            preserveIds && !s.stripEmptyMeta && !s.stripGeneratedNarratives
              ? "verbatim"
              : !preserveIds
                ? "prepared"
                : s.prepareMode,
        }));
        triggerRecompute(0);
      },

      setStripEmptyMeta: (stripEmptyMeta) => {
        set((s) => ({
          stripEmptyMeta,
          prepareMode:
            !stripEmptyMeta && s.preserveIds && !s.stripGeneratedNarratives
              ? "verbatim"
              : "prepared",
        }));
        triggerRecompute(0);
      },

      setStripGeneratedNarratives: (stripGeneratedNarratives) => {
        set((s) => ({
          stripGeneratedNarratives,
          prepareMode:
            !stripGeneratedNarratives && s.preserveIds && !s.stripEmptyMeta
              ? "verbatim"
              : "prepared",
        }));
        triggerRecompute(0);
      },

      setJsonText: (jsonText, immediate = false) => {
        budgetSeq++;
        const next = cloneComposerFields(get());
        next.jsonText = jsonText;
        next.originalJsonText = jsonText;
        clearBudgetFields(next, false);
        next.jsonDirty = computeJsonDirty(next.presetId, next.jsonText);
        set(next);
        scheduleRecompute(() => get().recompute(), immediate ? 0 : 180);
      },

      setJsonOpen: (open) => set({ jsonOpen: open }),

      resetPreset: () => {
        budgetSeq++;
        const next = cloneComposerFields(get());
        if (!resetCurrentPreset(next)) return;
        set(next);
        scheduleRecompute(() => get().recompute(), 0);
      },

      projectToDomain: (codecName) => {
        const proc = FROM_BUNDLE_PROCESSORS.find((p) => p.codecName === codecName);
        const domPreset = DOMAIN_PRESETS.find((d) => d.codecName === codecName);
        if (!proc || !domPreset) return;
        try {
          const cur = get();
          const sourceFhir = cur.originalJsonText || cur.jsonText;
          const result = proc.fromBundle(JSON.parse(sourceFhir));
          budgetSeq++;
          const next = cloneComposerFields(cur);
          applyProjectionResult(next, domPreset, result, sourceFhir);
          set({ ...next, jsonOpen: false });
          scheduleRecompute(() => get().recompute(), 0);
        } catch (err) {
          set({ jsonError: `Could not convert FHIR Bundle: ${(err as Error).message}` });
        }
      },

      revertProjection: () => {
        budgetSeq++;
        const next = cloneComposerFields(get());
        if (!revertProjectionToFhir(next)) return;
        set({ ...next, jsonOpen: true });
        scheduleRecompute(() => get().recompute(), 0);
      },

      setBudgetTarget: (target) => {
        if (target === "off") {
          get().resetBudget();
          return;
        }
        set({
          budgetTarget: target,
          budgetMode: "auto",
          budgetManualStepIds: [],
        });
        scheduleRecompute(() => get().applyBudgetAndRecompute(), 0);
      },

      toggleBudgetStep: (stepId, checked) => {
        const cur = get();
        const selected = new Set<string>(
          cur.budgetMode === "manual"
            ? cur.budgetManualStepIds
            : (cur.budgetResult?.active.appliedStepIds ?? []),
        );
        if (checked) selected.add(stepId);
        else selected.delete(stepId);

        if (selected.size === 0 && cur.budgetTarget === "off") {
          budgetSeq++;
          const next = cloneComposerFields(cur);
          clearBudgetFields(next, true);
          next.budgetStepsOpen = true;
          set(next);
          scheduleRecompute(() => get().recompute(), 0);
        } else {
          set({
            budgetStepsOpen: true,
            budgetMode: "manual",
            budgetManualStepIds: [...selected],
          });
          scheduleRecompute(() => get().applyBudgetAndRecompute(), 40);
        }
      },

      resetBudget: () => {
        budgetSeq++;
        const next = cloneComposerFields(get());
        clearBudgetFields(next, true);
        set(next);
        scheduleRecompute(() => get().recompute(), 0);
      },

      setBudgetStepsOpen: (open) => set({ budgetStepsOpen: open }),

      setLinkMode: (mode) => {
        if (get().linkMode === mode) return;
        if (mode === "link-only") {
          budgetSeq++;
          const next = cloneComposerFields(get());
          next.linkMode = mode;
          clearBudgetFields(next, true);
          set(next);
          scheduleRecompute(() => get().recompute(), 0);
        } else {
          set({ linkMode: mode });
          triggerRecompute(0);
        }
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
        set({
          shlLabel: label,
          shlLabelCustomized: label.trim() !== "" && label !== curTarget.label,
        });
        triggerRecompute(immediate ? 0 : 120);
      },

      setBindLocalShl: (bind) => {
        set({ bindLocalShl: bind });
        triggerRecompute(0);
      },

      attachShlinkForBudget: () => {
        const next = cloneComposerFields(get());
        const dom = findDomainPreset(next.presetId);
        next.linkMode = "summary-with-link";
        if (dom?.defaultShlTargetId) {
          maybeSyncDefaultTargetForPreset(next, dom, true);
        }
        set(next);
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

      applyBudgetAndRecompute: async () => {
        const bSeq = ++budgetSeq;
        const cur = get();
        const steps = getBudgetStepsForCodec(activeCodecName(cur));
        const linkMode = effectiveLinkMode(cur);

        if (
          !steps ||
          linkMode === "link-only" ||
          (cur.budgetMode === "auto" && cur.budgetTarget === "off")
        ) {
          set({
            budgetResult: null,
            budgetBusy: false,
            budgetError: null,
            jsonText: cur.originalJsonText,
            jsonDirty: computeJsonDirty(cur.presetId, cur.originalJsonText),
          });
          await get().recompute();
          return;
        }

        set({ budgetError: null, budgetBusy: true });

        try {
          const analysis = await applyBudgetFit({
            state: get(),
            qrPrefix: env.siteRootUrl() + "#" + SCHEME,
            baseHref: env.baseHref(),
            isStale: () => bSeq !== budgetSeq,
            onCodecBusy: (msg) => set({ codecBusy: msg }),
          });
          if (!analysis || bSeq !== budgetSeq) return;

          if (analysis.appliedSteps.length > 0) {
            set((s) => {
              const compact = JSON.stringify(analysis.active.model);
              const nextJson =
                !s.jsonOpen && compact.length > 40_000
                  ? compact
                  : JSON.stringify(analysis.active.model, null, 2);
              return {
                budgetResult: analysis,
                budgetBusy: false,
                jsonText: nextJson,
                jsonDirty: true,
                budgetStepsOpen: s.budgetMode === "auto" ? true : s.budgetStepsOpen,
              };
            });
          } else {
            set((s) => ({
              budgetResult: analysis,
              budgetBusy: false,
              jsonText: s.originalJsonText,
              jsonDirty: computeJsonDirty(s.presetId, s.originalJsonText),
            }));
          }
        } catch (e) {
          if (bSeq !== budgetSeq) return;
          set({
            budgetBusy: false,
            codecBusy: null,
            budgetError: (e as Error).message,
          });
          return;
        }

        await get().recompute();
      },

      recompute: async () => {
        const seq = ++recomputeSeq;
        set({ jsonError: null, signingError: null, clearMessage: null });

        try {
          const output = await composeCard({
            state: get(),
            siteRootUrl: env.siteRootUrl(),
            viewRootUrl: env.viewRootUrl(),
            baseHref: env.baseHref(),
            isStale: () => seq !== recomputeSeq,
            onCodecBusy: (msg) => set({ codecBusy: msg }),
            onSigningStart: () => set({ signingBusy: true }),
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
