/**
 * web/stores/packs-store.ts — Headless Zustand store for the Pack inspector (/packs/inspector/).
 *
 * Zero React mounting or DOM required for unit tests (`createPacksStore()`).
 */
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import type {
  PackCatalog,
  PackManifestEntry,
  PackObjectEntry,
} from "../core/packs/types.ts";
import type { DecodedPiece, StackedVocabSystem, VocabPiece } from "../core/packs/piece-decode.ts";

/** The decoder (and, inside it, Brotli) loads only when a piece is first opened. */
const loadPieceDecode = () => import("../core/packs/piece-decode.ts");

export type PacksExplorerTab = "dag" | "sharing" | "benchmarks";

export interface ObjectVerifyState {
  status: "verifying" | "verified" | "error";
  computedSha256?: string;
  fetchedBytes?: number;
  elapsedMs?: number;
  error?: string;
}

/** An opened piece: fetched once, SHA-256-verified, then decoded in the browser. */
export interface PieceState {
  status: "loading" | "ready" | "error";
  piece?: DecodedPiece;
  error?: string;
  /** Fetch + SHA-256 time. */
  fetchMs?: number;
  /** Brotli + CBOR decode time (includes loading the Brotli module on first use). */
  decodeMs?: number;
}

/** One code system stacked across a manifest's vocab pieces (for resolving `hot_ordinals`). */
export interface StackedVocabState {
  status: "loading" | "ready" | "error";
  system?: StackedVocabSystem;
  error?: string;
}

export function stackedVocabKey(manifestSha256: string, systemUri: string): string {
  return `${manifestSha256.toLowerCase()} ${systemUri}`;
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
  selectedObjectSha256: string | null;
  verifications: Record<string, ObjectVerifyState>;
  /** Opened pieces by lowercase sha256. */
  pieces: Record<string, PieceState>;
  /** Stacked systems by `stackedVocabKey(manifestSha256, systemUri)`. */
  stackedVocab: Record<string, StackedVocabState>;

  loadCatalog: (initialHash?: string) => Promise<void>;
  setCatalogDirect: (catalog: PackCatalog, initialHash?: string) => void;
  setActiveTab: (tab: PacksExplorerTab) => void;
  selectManifest: (domainOrHash: string) => void;
  selectObject: (sha256: string | null) => void;
  verifyObjectInBrowser: (sha256: string) => Promise<void>;
  /**
   * Fetch a piece once, verify its SHA-256 (also recorded in `verifications`), decode it, and
   * cache it in `pieces`. Resolves to the decoded piece, or `null` on error (see `pieces[sha].error`).
   */
  openPiece: (sha256: string) => Promise<DecodedPiece | null>;
  /**
   * Open the manifest's vocab pieces that define `systemUri` (per catalog details) and stack them
   * in manifest order. Resolves to the stacked system, or `null` on error.
   */
  openStackedVocab: (manifestSha256: string, systemUri: string) => Promise<StackedVocabSystem | null>;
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

/**
 * The inspector's address: `#<pack>` selects a Pack, `#<pack>/<piece id>` also opens one of its
 * pieces. The Pack part may also be a manifest id, key or (prefix of a) manifest SHA-256.
 */
export function resolveRoute(catalog: PackCatalog, hash?: string): { domain: string; pieceSha256: string | null } {
  const [packPart = "", piecePart = ""] = (hash ?? "").replace(/^#/, "").trim().split("/");
  const domain = resolveInitialManifest(catalog, packPart);
  const manifest = catalog.manifests.find((m) => m.domain === domain);
  const want = decodeURIComponent(piecePart).toLowerCase();
  const child = want
    ? manifest?.children.find((c) => c.id.toLowerCase() === want || c.sha256.toLowerCase() === want)
    : undefined;
  return { domain, pieceSha256: child?.sha256 ?? null };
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

export function getPieceState(state: Pick<PacksStoreState, "pieces">, sha256: string): PieceState | null {
  return state.pieces[sha256.toLowerCase()] ?? null;
}

const errorMessage = (e: unknown) => (e as Error)?.message || String(e);

export function createPacksStore(deps: PacksRuntimeDeps = {}) {
  const catalogUrl = deps.catalogUrl ?? "../catalog.json";
  const baseUrl = deps.baseUrl ?? "../../";
  const openingPieces = new Map<string, Promise<DecodedPiece | null>>();
  const openingStacks = new Map<string, Promise<StackedVocabSystem | null>>();

  /** Fetch `<sha>.bin` and check its SHA-256; network/HTTP failures throw. */
  async function fetchAndVerify(norm: string): Promise<{ bytes: Uint8Array; verify: ObjectVerifyState }> {
    const fetchFn = deps.fetchImpl ?? fetch;
    const url = `${baseUrl}packs/${norm}.bin`;
    const t0 = performance.now();
    const res = await fetchFn(url);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    const computed = await sha256HexBrowser(bytes);
    const elapsedMs = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
    const verify: ObjectVerifyState =
      computed === norm
        ? { status: "verified", computedSha256: computed, fetchedBytes: bytes.length, elapsedMs }
        : {
            status: "error",
            computedSha256: computed,
            fetchedBytes: bytes.length,
            elapsedMs,
            error: `SHA-256 mismatch: expected ${norm.slice(0, 12)}…, got ${computed.slice(0, 12)}…`,
          };
    return { bytes, verify };
  }

  return createStore<PacksStoreState>((set, get) => ({
    status: "idle",
    error: null,
    catalog: null,
    activeTab: "dag",
    selectedDomain: "ips-full",
    selectedObjectSha256: null,
    verifications: {},
    pieces: {},
    stackedVocab: {},

    setCatalogDirect: (catalog, initialHash) => {
      const { domain, pieceSha256 } = resolveRoute(catalog, initialHash);
      set({
        status: "ready",
        error: null,
        catalog,
        selectedDomain: domain,
        selectedObjectSha256: pieceSha256,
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
        const { domain, pieceSha256 } = resolveRoute(catalog, initialHash);
        set({
          status: "ready",
          error: null,
          catalog,
          selectedDomain: domain,
          selectedObjectSha256: pieceSha256,
        });
      } catch (e) {
        set({
          status: "error",
          error: errorMessage(e),
        });
      }
    },

    setActiveTab: (tab) => set({ activeTab: tab }),

    selectManifest: (domainOrHash) => {
      const cat = get().catalog;
      if (!cat) return;
      const { domain, pieceSha256 } = resolveRoute(cat, domainOrHash);
      set({ selectedDomain: domain, selectedObjectSha256: pieceSha256, activeTab: "dag" });
      const piece = pieceSha256 && cat.manifests.find((m) => m.domain === domain)?.children.find((c) => c.sha256 === pieceSha256);
      deps.onHashChange?.(piece ? `#${domain}/${encodeURIComponent(piece.id)}` : `#${domain}`);
    },

    selectObject: (sha256) => {
      const { catalog: cat, selectedDomain } = get();
      const piece = sha256 && cat?.manifests.find((m) => m.domain === selectedDomain)?.children.find((c) => c.sha256 === sha256);
      set({ selectedObjectSha256: piece ? sha256 : null });
      deps.onHashChange?.(piece ? `#${selectedDomain}/${encodeURIComponent(piece.id)}` : `#${selectedDomain}`);
    },

    verifyObjectInBrowser: async (sha256) => {
      const norm = sha256.toLowerCase();
      const setVerify = (v: ObjectVerifyState) => set((s) => ({ verifications: { ...s.verifications, [norm]: v } }));
      setVerify({ status: "verifying" });
      try {
        setVerify((await fetchAndVerify(norm)).verify);
      } catch (e) {
        setVerify({ status: "error", error: errorMessage(e) });
      }
    },

    openPiece: (sha256) => {
      const norm = sha256.toLowerCase();
      const existing = get().pieces[norm];
      if (existing?.status === "ready" && existing.piece) return Promise.resolve(existing.piece);
      const inflight = openingPieces.get(norm);
      if (inflight) return inflight;

      const setPiece = (p: PieceState) => set((s) => ({ pieces: { ...s.pieces, [norm]: p } }));
      const setVerify = (v: ObjectVerifyState) => set((s) => ({ verifications: { ...s.verifications, [norm]: v } }));
      const run = async (): Promise<DecodedPiece | null> => {
        setPiece({ status: "loading" });
        setVerify({ status: "verifying" });
        let fetchMs: number | undefined;
        try {
          const { bytes, verify } = await fetchAndVerify(norm);
          setVerify(verify);
          fetchMs = verify.elapsedMs;
          if (verify.status !== "verified") {
            setPiece({ status: "error", error: verify.error, fetchMs });
            return null;
          }
          const t0 = performance.now();
          const piece = await (await loadPieceDecode()).decodePiece(bytes);
          const decodeMs = Math.max(0.1, Number((performance.now() - t0).toFixed(1)));
          setPiece({ status: "ready", piece, fetchMs, decodeMs });
          return piece;
        } catch (e) {
          if (fetchMs === undefined) setVerify({ status: "error", error: errorMessage(e) });
          setPiece({ status: "error", error: errorMessage(e), ...(fetchMs !== undefined ? { fetchMs } : {}) });
          return null;
        } finally {
          openingPieces.delete(norm);
        }
      };
      const p = run();
      openingPieces.set(norm, p);
      return p;
    },

    openStackedVocab: (manifestSha256, systemUri) => {
      const key = stackedVocabKey(manifestSha256, systemUri);
      const existing = get().stackedVocab[key];
      if (existing?.status === "ready" && existing.system) return Promise.resolve(existing.system);
      const inflight = openingStacks.get(key);
      if (inflight) return inflight;

      const setStack = (v: StackedVocabState) => set((s) => ({ stackedVocab: { ...s.stackedVocab, [key]: v } }));
      const run = async (): Promise<StackedVocabSystem | null> => {
        setStack({ status: "loading" });
        try {
          const catalog = get().catalog;
          const norm = manifestSha256.toLowerCase();
          const manifest = catalog?.manifests.find((m) => m.sha256.toLowerCase() === norm);
          if (!catalog || !manifest) throw new Error(`Manifest ${norm.slice(0, 12)}… is not in the catalog`);
          // Only vocab pieces that define the system own ordinals for it; skipping the rest
          // leaves every base ordinal unchanged.
          const shas = manifest.children
            .filter((c) => c.kind === "vocab")
            .sort((a, b) => a.order - b.order)
            .map((c) => c.sha256.toLowerCase())
            .filter((sha) => {
              const systems = catalog.objects[sha]?.details?.systems;
              return !systems || systems.some((s) => s.uri === systemUri && s.count > 0);
            });
          const pieces = await Promise.all(shas.map((sha) => get().openPiece(sha)));
          const stackInput = pieces.map((piece, i) => {
            const sha = shas[i]!;
            if (!piece) throw new Error(`Vocab piece ${sha.slice(0, 12)}…: ${get().pieces[sha]?.error ?? "failed to open"}`);
            if (piece.kind !== "vocab") throw new Error(`Piece ${sha.slice(0, 12)}… is ${piece.kind}, not vocab`);
            return { piece: piece as VocabPiece, sha256: sha };
          });
          const system = (await loadPieceDecode()).stackVocabSystem(systemUri, stackInput);
          setStack({ status: "ready", system });
          return system;
        } catch (e) {
          setStack({ status: "error", error: errorMessage(e) });
          return null;
        } finally {
          openingStacks.delete(key);
        }
      };
      const p = run();
      openingStacks.set(key, p);
      return p;
    },
  }));
}

export const packsStore = createPacksStore({
  // The inspector is served at /packs/inspector/; the catalog and piece files sit in /packs/.
  catalogUrl: "../catalog.json",
  baseUrl: "../../",
  // A new history entry per Pack or piece, so Back returns from a piece to its Pack.
  onHashChange: (hash) => {
    if (typeof history !== "undefined" && typeof location !== "undefined") {
      if (location.hash !== hash) {
        history.pushState(history.state, "", hash);
      }
    }
  },
});

export function usePacksStore<T>(selector: (state: PacksStoreState) => T): T {
  return useStore(packsStore, selector);
}
