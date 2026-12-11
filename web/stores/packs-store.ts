/**
 * web/stores/packs-store.ts — Headless Zustand store for the Pack inspector (/packs/inspector/).
 *
 * Zero React mounting or DOM required for unit tests (`createPacksStore()`).
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import type {
  Mkv1ObjectKind,
  PackCatalog,
  PackManifestEntry,
  PackObjectEntry,
} from "../core/packs/types.ts";

export type PacksExplorerTab = "dag" | "sharing" | "benchmarks";
export type KindFilter = "all" | Exclude<Mkv1ObjectKind, "manifest">;
export type ScopeFilter = "all" | "shared" | "overlay";

export interface ObjectVerifyState {
  status: "verifying" | "verified" | "error";
  computedSha256?: string;
  fetchedBytes?: number;
  elapsedMs?: number;
  error?: string;
}

export interface PacksRuntimeDeps {
  fetchImpl?: typeof fetch;
  catalogUrl?: string;
  baseUrl?: string;
  onHashChange?: (hash: string) => void;
}

export interface PacksStoreState {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  catalog: PackCatalog | null;
  activeTab: PacksExplorerTab;
  selectedDomain: string;
  kindFilter: KindFilter;
  scopeFilter: ScopeFilter;
  searchQuery: string;
  selectedObjectSha256: string | null;
  verifications: Record<string, ObjectVerifyState>;

  loadCatalog: (initialHash?: string) => Promise<void>;
  setCatalogDirect: (catalog: PackCatalog, initialHash?: string) => void;
  setActiveTab: (tab: PacksExplorerTab) => void;
  selectManifest: (domainOrHash: string) => void;
  setKindFilter: (kind: KindFilter) => void;
  setScopeFilter: (scope: ScopeFilter) => void;
  setSearchQuery: (q: string) => void;
  selectObject: (sha256: string | null) => void;
  verifyObjectInBrowser: (sha256: string) => Promise<void>;
}

async function sha256HexBrowser(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  const arr = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    out += arr[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function resolveInitialManifest(catalog: PackCatalog, initialHash?: string): string {
  const clean = (initialHash ?? "").replace(/^#/, "").trim().toLowerCase();
  if (clean) {
    const byDomain = catalog.manifests.find(
      (m) => m.domain.toLowerCase() === clean || m.manifestKey.toLowerCase() === clean || m.id.toLowerCase() === clean,
    );
    if (byDomain) return byDomain.domain;
    const byHash = catalog.manifests.find((m) => m.sha256.toLowerCase() === clean || m.sha256.toLowerCase().startsWith(clean));
    if (byHash) return byHash.domain;
  }
  return catalog.manifests[0]?.domain ?? "ips-full";
}

export function getSelectedManifest(state: Pick<PacksStoreState, "catalog" | "selectedDomain">): PackManifestEntry | null {
  if (!state.catalog) return null;
  return (
    state.catalog.manifests.find((m) => m.domain === state.selectedDomain) ??
    state.catalog.manifests[0] ??
    null
  );
}

export function getSharedObjectsRanked(catalog: PackCatalog | null): PackObjectEntry[] {
  if (!catalog) return [];
  return Object.values(catalog.objects)
    .filter((o) => o.kind !== "manifest" && o.sharedCount > 0)
    .sort((a, b) => b.sharedCount - a.sharedCount || b.wireBytes - a.wireBytes || a.id.localeCompare(b.id));
}

export function createPacksStore(deps: PacksRuntimeDeps = {}) {
  const catalogUrl = deps.catalogUrl ?? "../catalog.json";
  const baseUrl = deps.baseUrl ?? "../../";

  return createStore<PacksStoreState>((set, get) => ({
    status: "idle",
    error: null,
    catalog: null,
    activeTab: "dag",
    selectedDomain: "ips-full",
    kindFilter: "all",
    scopeFilter: "all",
    searchQuery: "",
    selectedObjectSha256: null,
    verifications: {},

    setCatalogDirect: (catalog, initialHash) => {
      const domain = resolveInitialManifest(catalog, initialHash);
      set({
        status: "ready",
        error: null,
        catalog,
        selectedDomain: domain,
      });
    },

    loadCatalog: async (initialHash) => {
      set({ status: "loading", error: null });
      const fetchFn = deps.fetchImpl ?? fetch;
      try {
        const res = await fetchFn(catalogUrl);
        if (!res.ok) {
          throw new Error(`Failed to fetch pack catalog (${catalogUrl}): HTTP ${res.status}`);
        }
        const catalog = (await res.json()) as PackCatalog;
        const domain = resolveInitialManifest(catalog, initialHash);
        set({
          status: "ready",
          error: null,
          catalog,
          selectedDomain: domain,
        });
      } catch (e) {
        set({
          status: "error",
          error: (e as Error).message || String(e),
        });
      }
    },

    setActiveTab: (tab) => set({ activeTab: tab }),

    selectManifest: (domainOrHash) => {
      const cat = get().catalog;
      if (!cat) return;
      const domain = resolveInitialManifest(cat, domainOrHash);
      set({ selectedDomain: domain, selectedObjectSha256: null });
      deps.onHashChange?.(`#${domain}`);
    },

    setKindFilter: (kindFilter) => set({ kindFilter }),
    setScopeFilter: (scopeFilter) => set({ scopeFilter }),
    setSearchQuery: (searchQuery) => set({ searchQuery }),
    selectObject: (sha256) => set({ selectedObjectSha256: sha256 }),

    verifyObjectInBrowser: async (sha256) => {
      const norm = sha256.toLowerCase();
      set((s) => ({
        verifications: {
          ...s.verifications,
          [norm]: { status: "verifying" },
        },
      }));
      const fetchFn = deps.fetchImpl ?? fetch;
      const url = `${baseUrl}packs/${norm}.bin`;
      const t0 = performance.now();
      try {
        const res = await fetchFn(url);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} fetching ${url}`);
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const computed = await sha256HexBrowser(bytes);
        const elapsedMs = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
        if (computed !== norm) {
          set((s) => ({
            verifications: {
              ...s.verifications,
              [norm]: {
                status: "error",
                computedSha256: computed,
                fetchedBytes: bytes.length,
                elapsedMs,
                error: `SHA-256 mismatch: expected ${norm.slice(0, 12)}…, got ${computed.slice(0, 12)}…`,
              },
            },
          }));
          return;
        }
        set((s) => ({
          verifications: {
            ...s.verifications,
            [norm]: {
              status: "verified",
              computedSha256: computed,
              fetchedBytes: bytes.length,
              elapsedMs,
            },
          },
        }));
      } catch (e) {
        set((s) => ({
          verifications: {
            ...s.verifications,
            [norm]: {
              status: "error",
              error: (e as Error).message || String(e),
            },
          },
        }));
      }
    },
  }));
}

export const packsStore = createPacksStore({
  // The inspector is served at /packs/inspector/; the catalog and piece files sit in /packs/.
  catalogUrl: "../catalog.json",
  baseUrl: "../../",
  onHashChange: (hash) => {
    if (typeof history !== "undefined" && typeof location !== "undefined") {
      if (location.hash !== hash) {
        history.replaceState(history.state, "", hash);
      }
    }
  },
});

export function usePacksStore<T>(selector: (state: PacksStoreState) => T): T {
  return useStore(packsStore, selector);
}
