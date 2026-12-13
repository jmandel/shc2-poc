/**
 * web/stores/viewer-store.ts — Headless Zustand store for the Universal Viewer.
 *
 * Zero React mounting or DOM required for unit tests (`createViewerStore()`).
 */
import { EarlierDemo } from "../core/viewer/published-demos.ts";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { SCHEME, toLinkText } from "../../src/transport.ts";
import {
  CardError,
  demoFetch,
  loadRecord,
  NoSource,
  preloadMerkleDecoder as defaultPreloadMerkleDecoder,
  resolveAndVerifyShlink,
  UnknownLink,
  type LoadedRecord,
  type LoadOptions,
  type LoadProgress,
  type Source,
} from "../core/viewer/load.ts";
import type { ResolvedShlinkResult } from "../core/viewer/shl-resolve.ts";
import type { ActiveRecordState, ViewerErrorState } from "../core/viewer/state.ts";

export interface ViewerRuntimeDeps {
  loadRecordImpl?: (source: Source, opts?: LoadOptions) => Promise<LoadedRecord>;
  resolveShlinkImpl?: typeof resolveAndVerifyShlink;
  preloadMerkleDecoderImpl?: () => Promise<unknown>;
  onCompactHash?: (compactHash: string) => void;
}

export type MerkleDecoderPreloadStatus = "idle" | "loading" | "ready" | "unavailable";

export interface ViewerStoreState {
  status: "landing" | "loading" | "ready" | "error";
  merkleDecoderStatus: MerkleDecoderPreloadStatus;
  progress: LoadProgress | null;
  active: ActiveRecordState | null;
  error: ViewerErrorState | null;
  passcode: string;
  qrDialogOpen: boolean;
  focusNonce: number;

  preloadMerkleDecoder: () => Promise<void>;
  loadSource: (source: Source, focusResult?: boolean) => Promise<void>;
  fetchShlink: () => Promise<void>;
  setViewMode: (mode: "offline" | "remote") => void;
  setShlFileIndex: (idx: number) => void;
  setActivePluginId: (pluginId: string) => void;
  setPasscode: (val: string) => void;
  setQrDialogOpen: (open: boolean) => void;
  resetToLanding: () => void;
}

const CARD_HEADING = "This code or link could not be opened.";
const CARD_ADVICE = "Ask the person to show the code again, or to send the link again.";

export function createViewerStore(deps: ViewerRuntimeDeps = {}) {
  const loadFn = deps.loadRecordImpl ?? loadRecord;
  const resolveShlFn = deps.resolveShlinkImpl ?? resolveAndVerifyShlink;
  const preloadMerkleFn = deps.preloadMerkleDecoderImpl ?? (() => defaultPreloadMerkleDecoder());
  let loadSeq = 0;

  return createStore<ViewerStoreState>((set, get) => ({
    status: "landing",
    merkleDecoderStatus: "idle",
    progress: null,
    active: null,
    error: null,
    passcode: "",
    qrDialogOpen: false,
    focusNonce: 0,

    preloadMerkleDecoder: async () => {
      const cur = get().merkleDecoderStatus;
      if (cur === "loading" || cur === "ready") return;
      set({ merkleDecoderStatus: "loading" });
      try {
        await preloadMerkleFn();
        set({ merkleDecoderStatus: "ready" });
      } catch {
        set({ merkleDecoderStatus: "unavailable" });
      }
    },

    resetToLanding: () => {
      loadSeq++;
      set({
        status: "landing",
        progress: null,
        active: null,
        error: null,
        passcode: "",
        qrDialogOpen: false,
      });
    },

    loadSource: async (source, focusResult = false) => {
      const seq = ++loadSeq;
      if (source.kind === "none") {
        set({
          status: "landing",
          progress: null,
          active: null,
          error: null,
          passcode: "",
          qrDialogOpen: false,
          focusNonce: focusResult ? get().focusNonce + 1 : get().focusNonce,
        });
        return;
      }

      set({
        status: "loading",
        progress: {
          stage: "parsing",
          label: "Opening record locally",
          detail: "Preparing card envelope…",
          percent: 3,
        },
        error: null,
        qrDialogOpen: false,
      });

      let rec: LoadedRecord;
      try {
        rec = await loadFn(source, {
          onProgress: (progress) => {
            if (seq !== loadSeq) return;
            set({ progress });
          },
        });
      } catch (e) {
        if (seq !== loadSeq) return;
        if (e instanceof NoSource) {
          set({
            status: "landing",
            progress: null,
            active: null,
            error: null,
            focusNonce: focusResult ? get().focusNonce + 1 : get().focusNonce,
          });
        } else if (e instanceof EarlierDemo) {
          set({
            status: "error",
            progress: null,
            active: null,
            error: {
              heading: "This example uses an earlier card format.",
              message: e.message,
              demo: { alias: e.alias, current: e.current },
            },
            focusNonce: focusResult ? get().focusNonce + 1 : get().focusNonce,
          });
        } else if (e instanceof UnknownLink) {
          set({
            status: "error",
            progress: null,
            active: null,
            error: {
              heading: "This link wasn't recognized.",
              message: e.message,
              advice: "Check that the whole link was copied, or ask the person to send it again.",
            },
          });
        } else if (e instanceof CardError) {
          set({
            status: "error",
            progress: null,
            active: null,
            error: {
              heading: e.auth?.loud ? e.auth.label : CARD_HEADING,
              message: e.message,
              advice: CARD_ADVICE,
              auth: e.auth,
            },
          });
        } else if (source.kind === "shc2" || source.kind === "alias" || source.kind === "sample") {
          set({
            status: "error",
            progress: null,
            active: null,
            error: {
              heading: CARD_HEADING,
              message: `Something unexpected went wrong while decoding it (${(e as Error).message}).`,
              advice: CARD_ADVICE,
            },
          });
        } else {
          set({
            status: "error",
            progress: null,
            active: null,
            error: {
              heading: "This Bundle could not be read.",
              message: (e as Error).message,
            },
          });
        }
        return;
      }

      if (seq !== loadSeq) return;

      const shouldCompactHash =
        Boolean(rec.card?.bytes) &&
        (source.kind === "alias" ||
          source.kind === "sample" ||
          (source.kind === "shc2" && !source.digits.startsWith("b/")));
      if (shouldCompactHash && rec.card?.bytes) {
        const compactHash = toLinkText(rec.card.bytes, "#");
        deps.onCompactHash?.(compactHash);
      }

      set({
        status: "ready",
        progress: null,
        error: null,
        passcode: "",
        qrDialogOpen: false,
        focusNonce: focusResult ? get().focusNonce + 1 : get().focusNonce,
        active: {
          source,
          record: rec,
          resolvedShlink: null,
          viewMode: "offline",
          activePluginId: null,
          shlLoading: false,
          shlError: null,
        },
      });
    },

    fetchShlink: async () => {
      const cur = get().active;
      if (!cur?.record.shlink || cur.shlLoading) return;
      const passcode = get().passcode.trim() || undefined;
      set({
        active: { ...cur, shlLoading: true, shlError: null },
      });

      try {
        const res: ResolvedShlinkResult = await resolveShlFn(cur.record.shlink, {
          fetchFn: demoFetch,
          innerRawBody: cur.record.innerRawBody,
          passcode,
        });
        const latest = get().active;
        if (!latest || latest.record !== cur.record) return;
        if (res.resolvedFiles.length === 0) {
          set({
            active: {
              ...latest,
              shlLoading: false,
              shlError:
                "The linked record decrypted, but didn't contain a readable FHIR Bundle or health card.",
            },
          });
          return;
        }
        set({
          active: {
            ...latest,
            resolvedShlink: res,
            viewMode: "remote",
            activePluginId: null,
            shlLoading: false,
            shlError: null,
          },
          focusNonce: get().focusNonce + 1,
        });
      } catch (e) {
        const latest = get().active;
        if (!latest || latest.record !== cur.record) return;
        set({
          active: {
            ...latest,
            shlLoading: false,
            shlError: (e as Error).message,
          },
        });
      }
    },

    setViewMode: (mode) => {
      const cur = get().active;
      if (!cur || cur.viewMode === mode) return;
      set({ active: { ...cur, viewMode: mode, activePluginId: null } });
    },

    setShlFileIndex: (idx) => {
      const cur = get().active;
      if (!cur?.resolvedShlink) return;
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.resolvedShlink.resolvedFiles.length) {
        return;
      }
      set({
        active: {
          ...cur,
          resolvedShlink: { ...cur.resolvedShlink, activeIndex: idx },
          viewMode: "remote",
          activePluginId: null,
        },
      });
    },

    setActivePluginId: (pluginId) => {
      const cur = get().active;
      if (!cur || cur.activePluginId === pluginId) return;
      set({ active: { ...cur, activePluginId: pluginId } });
    },

    setPasscode: (val) => set({ passcode: val }),
    setQrDialogOpen: (open) => set({ qrDialogOpen: open }),
  }));
}

export const viewerStore = createViewerStore({
  onCompactHash: (compactHash) => {
    if (typeof location !== "undefined" && typeof history !== "undefined") {
      if (location.search) {
        const sp = new URLSearchParams(location.search);
        if (sp.has("sample")) {
          sp.delete("sample");
          const qs = sp.toString();
          history.replaceState(
            history.state,
            "",
            location.pathname + (qs ? `?${qs}` : "") + compactHash,
          );
          return;
        }
      }
      if (location.hash !== compactHash) {
        history.replaceState(history.state, "", compactHash);
      }
    }
  },
});

export function useViewerStore<T>(selector: (state: ViewerStoreState) => T): T {
  return useStore(viewerStore, selector);
}

export function normalizePasteToSource(raw: string): { kind: "hash"; hash: string } | { kind: "json"; text: string } {
  const text = raw.trim();
  const at = text.indexOf(SCHEME);
  if (at >= 0 && !text.startsWith("{")) {
    return { kind: "hash", hash: SCHEME + text.slice(at + SCHEME.length).replace(/\s+/g, "") };
  }
  return { kind: "json", text };
}
