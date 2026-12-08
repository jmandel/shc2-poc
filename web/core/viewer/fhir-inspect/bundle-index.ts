/**
 * web/core/viewer/fhir-inspect/bundle-index.ts — One-pass index over a FHIR Bundle:
 * stable entry keys, reference resolution (fullUrl, Type/id, absolute URLs, urn:uuid,
 * `#contained`), forward references and lazily-built reverse ("referenced by") links.
 *
 * Built once per bundle (memoised by the caller); every operation is O(1) or O(resource size)
 * except `refsIn`, which is built on first use in a single O(total references) pass.
 *
 * ZERO React, ZERO DOM.
 */
import { isObj } from "./datatypes.ts";
import type { RefResolver, RefVM } from "./types.ts";

export interface IndexedEntry {
  /** Stable key: "Type/id" when unique in the bundle, otherwise "entry-<n>". */
  key: string;
  /** DOM-safe anchor id derived from the key. */
  anchorId: string;
  /** Position in Bundle.entry. */
  position: number;
  fullUrl: string;
  resource: any;
}

export interface OutgoingRef {
  /** Dotted path of the Reference inside the resource (no array indices). */
  path: string;
  /** The raw Reference object. */
  ref: Record<string, any>;
}

/** Walk a resource and collect every Reference-shaped object (`{ reference: string }`). */
export function collectReferences(resource: any): OutgoingRef[] {
  const out: OutgoingRef[] = [];
  const walk = (v: any, path: string) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x, path);
      return;
    }
    if (!isObj(v)) return;
    if (typeof v.reference === "string" && v.reference) out.push({ path, ref: v });
    for (const k of Object.keys(v)) {
      if (k === "contained" && path === "") continue; // contained resources own their refs
      const child = v[k];
      if (child != null && typeof child === "object") walk(child, path ? `${path}.${k}` : k);
    }
  };
  walk(resource, "");
  return out;
}

export function anchorIdFor(key: string): string {
  return `r-${key.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
}

const ABS_TAIL = /([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/;

export class BundleIndex implements RefResolver {
  readonly entries: IndexedEntry[] = [];
  private readonly byKey = new Map<string, IndexedEntry>();
  private readonly lookup = new Map<string, IndexedEntry>();
  private reverse: Map<string, { fromKey: string; path: string }[]> | null = null;
  private readonly titleCache = new WeakMap<object, string>();
  private readonly byResource = new WeakMap<object, IndexedEntry>();

  constructor(
    readonly bundle: any,
    /** Injected title function (from the template registry) to avoid an import cycle. */
    private readonly titler: (resource: any, index: BundleIndex) => string,
  ) {
    const raw: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
    const idCounts = new Map<string, number>();
    for (const e of raw) {
      const r = e?.resource;
      if (isObj(r) && r.resourceType && r.id != null) {
        const k = `${r.resourceType}/${r.id}`;
        idCounts.set(k, (idCounts.get(k) ?? 0) + 1);
      }
    }
    raw.forEach((e, position) => {
      const r = e?.resource;
      if (!isObj(r)) return;
      const typed = r.resourceType && r.id != null ? `${r.resourceType}/${r.id}` : "";
      const key = typed && idCounts.get(typed) === 1 ? typed : `entry-${position}`;
      const fullUrl = typeof e.fullUrl === "string" ? e.fullUrl : "";
      const entry: IndexedEntry = { key, anchorId: anchorIdFor(key), position, fullUrl, resource: r };
      this.entries.push(entry);
      this.byKey.set(key, entry);
      this.byResource.set(r, entry);
      if (fullUrl && !this.lookup.has(fullUrl)) this.lookup.set(fullUrl, entry);
      if (typed && !this.lookup.has(typed)) this.lookup.set(typed, entry);
    });
  }

  get(key: string): IndexedEntry | undefined {
    return this.byKey.get(key);
  }

  /** Find the entry a reference string points at (not contained resources). */
  entryFor(refStr: string): IndexedEntry | undefined {
    if (!refStr || refStr.startsWith("#")) return undefined;
    const direct = this.lookup.get(refStr);
    if (direct) return direct;
    const noHist = refStr.replace(/\/_history\/[^/]+$/, "");
    const plain = this.lookup.get(noHist);
    if (plain) return plain;
    const m = ABS_TAIL.exec(noHist);
    return m ? this.lookup.get(`${m[1]}/${m[2]}`) : undefined;
  }

  /** Entry holding a given top-level resource object (identity lookup). */
  entryOfResource(resource: any): IndexedEntry | undefined {
    return isObj(resource) ? this.byResource.get(resource) : undefined;
  }

  resolve(ref: unknown, container?: any): any | null {
    const refStr = typeof ref === "string" ? ref : isObj(ref) && typeof ref.reference === "string" ? ref.reference : "";
    if (!refStr) return null;
    if (refStr.startsWith("#")) {
      const cid = refStr.slice(1);
      const contained: any[] = Array.isArray(container?.contained) ? container.contained : [];
      if (!cid) return container ?? null; // "#" = the container itself
      return contained.find((c) => isObj(c) && String(c.id ?? "") === cid) ?? null;
    }
    return this.entryFor(refStr)?.resource ?? null;
  }

  refVM(ref: unknown, container?: any): RefVM {
    const o: Record<string, any> = typeof ref === "string" ? { reference: ref } : isObj(ref) ? ref : {};
    const reference = typeof o.reference === "string" ? o.reference : "";
    const display = typeof o.display === "string" ? o.display : "";
    let targetKey: string | null = null;
    let target: any = null;
    if (reference.startsWith("#")) {
      target = this.resolve(reference, container);
      const parent = container ? this.entryOfResource(container) : undefined;
      targetKey = target && parent ? parent.key : null;
    } else if (reference) {
      const e = this.entryFor(reference);
      if (e) {
        target = e.resource;
        targetKey = e.key;
      }
    }
    const parsedType = ABS_TAIL.exec(reference)?.[1] ?? (typeof o.type === "string" ? o.type : "");
    return {
      reference,
      display,
      targetKey,
      targetType: target?.resourceType ? String(target.resourceType) : parsedType,
      targetTitle: target ? this.titleOf(target) : "",
    };
  }

  titleOf(resource: any): string {
    if (!isObj(resource)) return "";
    const hit = this.titleCache.get(resource);
    if (hit != null) return hit;
    // Guard against reference cycles while computing titles.
    this.titleCache.set(resource, String(resource?.resourceType ?? "Resource"));
    const t = this.titler(resource, this);
    this.titleCache.set(resource, t);
    return t;
  }

  /** Keys of entries that reference `key` (built lazily, one pass over all references). */
  refsIn(key: string): { fromKey: string; path: string }[] {
    if (!this.reverse) {
      const rev = new Map<string, { fromKey: string; path: string }[]>();
      for (const e of this.entries) {
        const seen = new Set<string>();
        for (const { path, ref } of collectReferences(e.resource)) {
          const target = this.entryFor(ref.reference);
          if (!target || target.key === e.key) continue;
          const dedupe = `${target.key}\u0000${path}`;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          const list = rev.get(target.key);
          if (list) list.push({ fromKey: e.key, path });
          else rev.set(target.key, [{ fromKey: e.key, path }]);
        }
      }
      this.reverse = rev;
    }
    return this.reverse.get(key) ?? [];
  }
}
