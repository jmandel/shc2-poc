// Small helpers for rewriting FHIR Bundles: deterministic randomness, tree walks, references.

export type Json = any;

/** mulberry32: small seeded PRNG, enough for shuffles and synthetic ids. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join("|")) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function uuid(r: () => number): string {
  const hex = Array.from({ length: 32 }, () => Math.floor(r() * 16).toString(16)).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function clone<T>(x: T): T {
  return structuredClone(x);
}

export const isObj = (x: unknown): x is Record<string, Json> => !!x && typeof x === "object" && !Array.isArray(x);

/** Visits every object in the tree (pre-order). `key` is the member name it sits under, if any. */
export function walk(node: Json, fn: (obj: Record<string, Json>, key: string | null, parent: Json) => void, key: string | null = null, parent: Json = null): void {
  if (Array.isArray(node)) {
    for (const x of node) walk(x, fn, key, parent);
  } else if (isObj(node)) {
    fn(node, key, parent);
    for (const [k, v] of Object.entries(node)) if (v && typeof v === "object") walk(v, fn, k, node);
  }
}

/** Every resource in the Bundle: entry resources, then (optionally) their contained resources. */
export function resources(b: Json, withContained = true): Record<string, Json>[] {
  const out: Record<string, Json>[] = [];
  for (const e of b.entry ?? []) {
    if (!isObj(e.resource)) continue;
    out.push(e.resource);
    if (withContained) for (const c of e.resource.contained ?? []) if (isObj(c)) out.push(c);
  }
  return out;
}

/** CodeableConcepts: objects with a `coding` array of Coding-shaped objects. */
export function codeableConcepts(b: Json): Record<string, Json>[] {
  const out: Record<string, Json>[] = [];
  walk(b, (o) => {
    if (Array.isArray(o.coding) && o.coding.length > 0 && o.coding.every((c: Json) => isObj(c) && (typeof c.code === "string" || typeof c.system === "string"))) out.push(o);
  });
  return out;
}

/** Reference objects: any object with a string `reference`. */
export function referenceObjects(b: Json): Record<string, Json>[] {
  const out: Record<string, Json>[] = [];
  walk(b, (o) => {
    if (typeof o.reference === "string") out.push(o);
  });
  return out;
}

/** Resolves a reference string to an entry index (by fullUrl, absolute/relative Type/id). */
export function makeResolver(b: Json): (ref: string) => number | undefined {
  const map = new Map<string, number>();
  (b.entry ?? []).forEach((e: Json, i: number) => {
    if (typeof e.fullUrl === "string") map.set(e.fullUrl, i);
    const r = e.resource;
    if (isObj(r) && typeof r.id === "string") {
      const rel = `${r.resourceType}/${r.id}`;
      if (!map.has(rel)) map.set(rel, i);
    }
  });
  return (ref: string) => {
    if (map.has(ref)) return map.get(ref);
    const s = ref.replace(/^\.\//, "");
    if (map.has(s)) return map.get(s);
    const m = /([A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/.exec(s);
    if (m && map.has(m[1]!)) return map.get(m[1]!);
    return undefined;
  };
}

const RESOURCE_INDEX = /^resource:(\d+)$/;

/**
 * Rebuilds `b.entry` in a new order (old indices; omitted indices are dropped). Index-based
 * addressing (`resource:N` fullUrls/references, and ids equal to the old index) follows the move,
 * so the result says the same thing as the input.
 */
export function reorderEntries(b: Json, order: number[]): Json {
  const out = clone(b);
  const oldEntries = b.entry ?? [];
  const resolve = makeResolver(b);
  const newIndex = new Map<number, number>();
  order.forEach((oldIdx, n) => newIndex.set(oldIdx, n));
  for (const ref of referenceObjects(out)) {
    if (!RESOURCE_INDEX.test(ref.reference)) continue;
    const i = resolve(ref.reference);
    if (i !== undefined && newIndex.has(i)) ref.reference = `resource:${newIndex.get(i)}`;
  }
  out.entry = order.map((oldIdx) => out.entry[oldIdx]);
  out.entry.forEach((e: Json, n: number) => {
    const oldIdx = order[n]!;
    if (typeof oldEntries[oldIdx]?.fullUrl === "string" && RESOURCE_INDEX.test(oldEntries[oldIdx].fullUrl)) e.fullUrl = `resource:${n}`;
    if (isObj(e.resource) && e.resource.id === String(oldIdx)) e.resource.id = String(n);
  });
  return out;
}

/** Rewrites every entry's fullUrl and every resolvable reference using the given forms. */
export function rewriteAddressing(
  b: Json,
  fullUrlFor: (i: number, res: Json) => string | undefined,
  refFor: (i: number, res: Json) => string,
): Json {
  const out = clone(b);
  const resolve = makeResolver(b);
  for (const ref of referenceObjects(out)) {
    const i = resolve(ref.reference);
    if (i !== undefined) ref.reference = refFor(i, out.entry[i].resource);
  }
  out.entry.forEach((e: Json, i: number) => {
    const fu = fullUrlFor(i, e.resource);
    if (fu === undefined) delete e.fullUrl;
    else e.fullUrl = fu;
  });
  return out;
}

export const DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Applies `fn` to every string member value in the tree; a returned string replaces it. */
export function mapStrings(node: Json, fn: (s: string, key: string, parent: Record<string, Json>) => string | undefined): void {
  walk(node, (o) => {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "string") {
        const r = fn(v, k, o);
        if (r !== undefined) o[k] = r;
      } else if (Array.isArray(v)) {
        v.forEach((x, j) => {
          if (typeof x === "string") {
            const r = fn(x, k, o);
            if (r !== undefined) v[j] = r;
          }
        });
      }
    }
  });
}

/** Re-expresses a dateTime instant at a fixed offset (minutes east of UTC), keeping its precision. */
export function shiftToOffset(s: string, offsetMin: number): string | undefined {
  const m = DATETIME_RE.exec(s);
  if (!m) return undefined;
  const [, date, hh, mi, ss, frac, tz] = m;
  const tzMin = tz === "Z" ? 0 : (tz![0] === "-" ? -1 : 1) * (Number(tz!.slice(1, 3)) * 60 + Number(tz!.slice(4, 6)));
  const utcMs = Date.UTC(+date!.slice(0, 4), +date!.slice(5, 7) - 1, +date!.slice(8, 10), +hh!, +mi!, ss ? +ss : 0) - tzMin * 60000;
  const local = new Date(utcMs + offsetMin * 60000);
  const p2 = (n: number) => String(n).padStart(2, "0");
  const d = `${local.getUTCFullYear()}-${p2(local.getUTCMonth() + 1)}-${p2(local.getUTCDate())}`;
  const t = `${p2(local.getUTCHours())}:${p2(local.getUTCMinutes())}${ss !== undefined ? `:${p2(local.getUTCSeconds())}${frac ?? ""}` : ""}`;
  const off = offsetMin === 0 ? "Z" : `${offsetMin < 0 ? "-" : "+"}${p2(Math.floor(Math.abs(offsetMin) / 60))}:${p2(Math.abs(offsetMin) % 60)}`;
  return `${d}T${t}${off}`;
}
