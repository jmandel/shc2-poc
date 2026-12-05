/**
 * Deep, FHIR-version-agnostic `resource:#` reference rewrite engine for `fhir-generic` (Codec #1).
 *
 * Pure TypeScript — zero Node-only imports, works identically in browsers and Bun across
 * FHIR R4, R4B, R5, and R6 Bundles.
 *
 * Default behavior (`preserveIds: false`):
 *  1. Indexes every `bundle.entry[i]` (with a `resource`) by all internal address forms:
 *     exact `fullUrl`, `/_history/...`-stripped URL, relative `ResourceType/id`
 *     (from both `resource.resourceType + "/" + resource.id` and HTTP(S) `fullUrl` paths),
 *     and `<bundle-base> + ResourceType/id`.
 *  2. Deep-clones the Bundle, rewrites each mapped `entry[i].fullUrl` to `"resource:" + i`,
 *     strips top-level `entry[i].resource.id` (never touching `contained[].id`), and recursively
 *     rewrites every internal `Reference.reference` string anywhere in the tree to `"resource:" + targetIndex`.
 *  3. Leaves `#contained` references, unmatched external URLs, `Bundle.link`, `Bundle.meta`,
 *     `Bundle.type`, `Bundle.timestamp`, etc. completely intact.
 *
 * Opt-out (`preserveIds: true`):
 *  Returns a deep clone of the Bundle with zero `fullUrl`, `id`, or `reference` mutations.
 */

export interface PrepareOptions {
  /** When true, keep original `fullUrl`, `resource.id`, and `Reference.reference` values untouched. Default: false. */
  preserveIds?: boolean;
}

export interface PrepareStats {
  rewrittenEntries: number;
  rewrittenRefs: number;
  strippedIds: number;
  savedBytes: number;
}

export interface PrepareResult<T = any> {
  bundle: T;
  stats: PrepareStats;
}

const HTTP_URL_RE = /^https?:\/\/[^/?#]+/i;
const HISTORY_SUFFIX_RE = /\/_history\/[^/?#]+$/;
const RESOURCE_TYPE_RE = /^[A-Z][A-Za-z0-9]+$/;

function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function stripHistory(url: string): string {
  const hashIdx = url.indexOf("#");
  const queryIdx = url.indexOf("?");
  let end = url.length;
  if (queryIdx !== -1 && queryIdx < end) end = queryIdx;
  if (hashIdx !== -1 && hashIdx < end) end = hashIdx;
  const base = url.slice(0, end);
  if (!HISTORY_SUFFIX_RE.test(base)) return url;
  return base.replace(HISTORY_SUFFIX_RE, "");
}

/**
 * If `fullUrl` is an HTTP(S) URL ending in `.../<ResourceType>/<id>` (optionally with `/_history/<v>`),
 * extract `{ basePrefix, relative }` where `basePrefix` ends with `/` and `relative` is `<ResourceType>/<id>`.
 */
function parseHttpResourceUrl(fullUrl: string): { basePrefix: string; relative: string; versionless: string } | null {
  if (!HTTP_URL_RE.test(fullUrl)) return null;
  const hashIdx = fullUrl.indexOf("#");
  const queryIdx = fullUrl.indexOf("?");
  let end = fullUrl.length;
  if (queryIdx !== -1 && queryIdx < end) end = queryIdx;
  if (hashIdx !== -1 && hashIdx < end) end = hashIdx;

  const clean = fullUrl.slice(0, end).replace(HISTORY_SUFFIX_RE, "");
  const schemeEnd = clean.indexOf("://");
  const firstSlash = clean.indexOf("/", schemeEnd + 3);
  if (firstSlash === -1) return null;

  const path = clean.slice(firstSlash + 1);
  const segs = path.split("/").filter((s) => s.length > 0);
  if (segs.length < 2) return null;

  const resType = segs[segs.length - 2]!;
  const resId = segs[segs.length - 1]!;
  if (!RESOURCE_TYPE_RE.test(resType) || resId.length === 0) return null;

  const relative = `${resType}/${resId}`;
  const prefixLen = clean.length - relative.length;
  const basePrefix = clean.slice(0, prefixLen);
  if (!basePrefix.endsWith("/")) return null;

  return { basePrefix, relative, versionless: clean };
}

/**
 * Rewrite internal FHIR Bundle entry URLs and references to compact `resource:#` form.
 *
 * Works across FHIR R4, R4B, R5, and R6 without relying on any version-specific field list.
 */
export function prepareBundle<T = any>(bundle: T, opts?: PrepareOptions): PrepareResult<T> {
  const cloned = deepClone(bundle) as any;

  if (opts?.preserveIds === true) {
    return {
      bundle: cloned,
      stats: { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 },
    };
  }

  if (!cloned || typeof cloned !== "object" || !Array.isArray(cloned.entry) || cloned.entry.length === 0) {
    return {
      bundle: cloned,
      stats: { rewrittenEntries: 0, rewrittenRefs: 0, strippedIds: 0, savedBytes: 0 },
    };
  }

  const origLen = JSON.stringify(bundle).length;

  // Map from lookup key -> target entry index, or -1 if ambiguous (multiple entries share a relative key).
  const exactTargets = new Map<string, number>();
  const relativeTargets = new Map<string, number>();
  const basePrefixes = new Set<string>();
  const entryRelatives: Array<string[]> = [];

  const addUnique = (map: Map<string, number>, key: string, idx: number) => {
    if (!key) return;
    const prev = map.get(key);
    if (prev === undefined) {
      map.set(key, idx);
    } else if (prev !== idx) {
      map.set(key, -1); // ambiguous across multiple entries
    }
  };

  // Pass 1: Build complete target index across all entries with resources.
  for (let i = 0; i < cloned.entry.length; i++) {
    const entry = cloned.entry[i];
    const rels: string[] = [];
    entryRelatives.push(rels);

    if (!entry || typeof entry !== "object") continue;
    const res = entry.resource;
    if (!res || typeof res !== "object") continue;

    const fullUrl = typeof entry.fullUrl === "string" ? entry.fullUrl : "";
    if (fullUrl) {
      addUnique(exactTargets, fullUrl, i);
      const stripped = stripHistory(fullUrl);
      if (stripped !== fullUrl) {
        addUnique(exactTargets, stripped, i);
      }
      const parsed = parseHttpResourceUrl(fullUrl);
      if (parsed) {
        basePrefixes.add(parsed.basePrefix);
        addUnique(exactTargets, parsed.versionless, i);
        addUnique(relativeTargets, parsed.relative, i);
        rels.push(parsed.relative);
      } else if (!fullUrl.includes(":")) {
        // Already a relative fullUrl like "Patient/123"
        const cleanRel = stripHistory(fullUrl).replace(/^\.\//, "");
        addUnique(relativeTargets, cleanRel, i);
        if (!rels.includes(cleanRel)) rels.push(cleanRel);
      }
    }

    if (typeof res.resourceType === "string" && typeof res.id === "string" && res.id.length > 0) {
      const rel = `${res.resourceType}/${res.id}`;
      addUnique(relativeTargets, rel, i);
      if (!rels.includes(rel)) rels.push(rel);
    }
  }

  // Also map `<known-base-prefix> + ResourceType/id` for every entry so full URLs
  // sharing a bundle server base resolve even if an entry lacked `fullUrl` or used `urn:uuid:`.
  for (let i = 0; i < entryRelatives.length; i++) {
    const rels = entryRelatives[i]!;
    for (const rel of rels) {
      for (const base of basePrefixes) {
        const composed = `${base}${rel}`;
        if (!exactTargets.has(composed)) {
          exactTargets.set(composed, i);
        }
      }
    }
  }

  const resolveRef = (ref: string): number | null => {
    if (!ref || ref.startsWith("#") || ref.startsWith("resource:")) return null;

    const tryKey = (k: string): number | null => {
      const exact = exactTargets.get(k);
      if (exact !== undefined && exact >= 0) return exact;
      const rel = relativeTargets.get(k);
      if (rel !== undefined && rel >= 0) return rel;
      return null;
    };

    // 1. Direct exact or relative match
    let hit = tryKey(ref);
    if (hit !== null) return hit;

    // 2. Strip leading "./"
    const noDot = ref.startsWith("./") ? ref.slice(2) : ref;
    if (noDot !== ref) {
      hit = tryKey(noDot);
      if (hit !== null) return hit;
    }

    // 3. Strip trailing "/_history/<vid>"
    const noHist = stripHistory(noDot);
    if (noHist !== noDot) {
      hit = tryKey(noHist);
      if (hit !== null) return hit;
    }

    // 4. Match known HTTP(S) base prefix from this Bundle
    for (const base of basePrefixes) {
      if (noHist.startsWith(base)) {
        const suffix = noHist.slice(base.length);
        const rel = relativeTargets.get(suffix);
        if (rel !== undefined && rel >= 0) return rel;
      }
    }

    return null;
  };

  let rewrittenEntries = 0;
  let rewrittenRefs = 0;
  let strippedIds = 0;

  // Recursive walker rewriting any `{ reference: string }` object anywhere inside a resource tree.
  const walkReferences = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (let k = 0; k < node.length; k++) {
        walkReferences(node[k]);
      }
      return;
    }
    const obj = node as Record<string, unknown>;
    if (typeof obj.reference === "string") {
      const targetIdx = resolveRef(obj.reference);
      if (targetIdx !== null) {
        const nextRef = `resource:${targetIdx}`;
        if (obj.reference !== nextRef) {
          obj.reference = nextRef;
          rewrittenRefs++;
        }
      }
    }
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === "object") {
        walkReferences(val);
      }
    }
  };

  // Pass 2: Rewrite entry fullUrls, strip top-level resource.id, and rewrite all internal references.
  for (let i = 0; i < cloned.entry.length; i++) {
    const entry = cloned.entry[i];
    if (!entry || typeof entry !== "object") continue;
    const res = entry.resource;
    if (!res || typeof res !== "object") continue;

    const targetFullUrl = `resource:${i}`;
    if (entry.fullUrl !== targetFullUrl) {
      entry.fullUrl = targetFullUrl;
      rewrittenEntries++;
    }

    if (typeof res.id === "string") {
      delete res.id;
      strippedIds++;
    }

    walkReferences(res);
  }

  if (cloned.signature && typeof cloned.signature === "object") {
    walkReferences(cloned.signature);
  }

  const outLen = JSON.stringify(cloned).length;
  return {
    bundle: cloned,
    stats: {
      rewrittenEntries,
      rewrittenRefs,
      strippedIds,
      savedBytes: origLen - outLen,
    },
  };
}
