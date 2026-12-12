// Optional issuer-side FHIR Bundle preparation & transparent thinning report.
//
// Pure browser- and Bun-safe TypeScript (zero `node:*` imports) matching Rust
// `crates/shc2-merkle/src/prepare.rs` (`shc2_prepare`) semantics 1-to-1.
//
// Supports both bare FHIR Bundles (`{ resourceType: "Bundle", ... }`) and SHC2 card envelopes
// (`{ bundle: Bundle, shlink?: EmbeddedLink }`).
//
// When a `shc2-merkle-encode.wasm` instance is supplied (`opts.wasmEncoder`), delegates the
// bundle transformation to Rust `shc2_prepare` and emits the exact same transparent
// `ThinningReport` as the pure-TS fallback.

export type PrepareRefMode = "preserve" | "resourceIndex";

export interface PreparePolicy {
  /** Preset mode: `"verbatim"` disables all transforms by default; `"compact"` enables compact defaults. */
  mode?: "verbatim" | "compact";
  /** Rewrite internal `urn:uuid:*`, `http(s)://.../Type/id`, and `Type/id` refs to `resource:0..N-1` and drop rewritten `entry.fullUrl`. */
  refs?: PrepareRefMode;
  /**
   * Strip top-level `Bundle.entry[].resource.id` (never touches `contained[].id`, `keepIdsFor`,
   * or — when `refs === "preserve"` — any ID still referenced via `ResourceType/id`).
   */
  stripIds?: boolean;
  /** Resource types whose top-level `resource.id` is preserved even when `stripIds` is true. */
  keepIdsFor?: string[];
  /** Strip empty `meta: {}` objects without dropping `meta.profile`, `meta.tag`, `meta.security`, etc. */
  stripEmptyMeta?: boolean;
  /**
   * Strip entry `resource.text` FHIR `Narrative` objects ONLY when `text.status === "generated"`.
   * Strictly preserves `status: "additional"`, `"extensions"`, `"empty"`, unknown statuses, and `CodeableConcept.text`.
   */
  stripGeneratedNarratives?: boolean;
}

export interface ResolvedPreparePolicy {
  refs: PrepareRefMode;
  stripIds: boolean;
  keepIdsFor: string[];
  stripEmptyMeta: boolean;
  stripGeneratedNarratives: boolean;
}

export const VERBATIM_PREPARE_POLICY: Readonly<ResolvedPreparePolicy> = Object.freeze({
  refs: "preserve",
  stripIds: false,
  keepIdsFor: [],
  stripEmptyMeta: false,
  stripGeneratedNarratives: false,
});

export const COMPACT_PREPARE_POLICY: Readonly<ResolvedPreparePolicy> = Object.freeze({
  refs: "resourceIndex",
  stripIds: true,
  keepIdsFor: [],
  stripEmptyMeta: true,
  stripGeneratedNarratives: true,
});

export interface ThinningChangeItem {
  category: "refs" | "ids" | "meta" | "narratives" | "budget-step" | "projection";
  action: string;
  count: number;
  reason: string;
  preservedCount?: number;
}

export interface ThinningReport {
  mode: "verbatim" | "prepared" | "thinned";
  policy: ResolvedPreparePolicy;
  engine: "wasm" | "ts";
  changed: boolean;
  originalBytes: number;
  preparedBytes: number;
  savedBytes: number;
  /** Number of `entry[].fullUrl` fields dropped after rewriting references to `resource:0..N-1`. */
  droppedFullUrls: number;
  /** Alias for `droppedFullUrls`. */
  rewrittenEntries: number;
  rewrittenRefs: number;
  strippedIds: number;
  keptIds: number;
  strippedEmptyMeta: number;
  strippedNarratives: number;
  preservedNarratives: number;
  changes: ThinningChangeItem[];
  receipts: string[];
}

export interface PrepareBundleResult<T = any> {
  bundle: T;
  thinningReport: ThinningReport;
}

/** Minimal structural interface satisfied by `MerkleWasmEncoder` from `src/merkle-wasm.ts`. */
export interface MerklePrepareCapable {
  prepareBundle(
    docOrJson: unknown,
    policy?: ResolvedPreparePolicy,
  ): { doc: any; text: string; milliseconds: number };
}

export interface PrepareBundleOptions {
  /** Optional `shc2-merkle-encode.wasm` encoder wrapper; if provided, delegates to `shc2_prepare`. */
  wasmEncoder?: MerklePrepareCapable;
}

const UTF8_ENC = new TextEncoder();

function utf8Len(text: string): number {
  return UTF8_ENC.encode(text).length;
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

/** Resolves a partial `PreparePolicy` (or preset mode) into explicit deterministic booleans. */
export function resolvePreparePolicy(policy?: PreparePolicy): ResolvedPreparePolicy {
  const isVerbatim = policy?.mode === "verbatim";
  const base = isVerbatim ? VERBATIM_PREPARE_POLICY : COMPACT_PREPARE_POLICY;
  const keepIdsFor = policy?.keepIdsFor
    ? Array.from(new Set(policy.keepIdsFor.filter((x) => typeof x === "string" && x.length > 0)))
    : [...base.keepIdsFor];
  return {
    refs: policy?.refs ?? base.refs,
    stripIds: policy?.stripIds ?? base.stripIds,
    keepIdsFor,
    stripEmptyMeta: policy?.stripEmptyMeta ?? base.stripEmptyMeta,
    stripGeneratedNarratives: policy?.stripGeneratedNarratives ?? base.stripGeneratedNarratives,
  };
}

/** Returns `true` when the resolved policy performs zero mutations (verbatim passthrough). */
export function isVerbatimPolicy(policy: ResolvedPreparePolicy): boolean {
  return (
    policy.refs === "preserve" &&
    !policy.stripIds &&
    !policy.stripEmptyMeta &&
    !policy.stripGeneratedNarratives
  );
}

/** Matches Rust `url_type_id_tail`: extracts `ResourceType/id` tail from `http(s)://.../ResourceType/id`. */
function urlTypeIdTail(u: string): string | null {
  let rest: string;
  if (u.startsWith("http://")) rest = u.slice("http://".length);
  else if (u.startsWith("https://")) rest = u.slice("https://".length);
  else return null;

  const parts = rest.split("/").filter((p) => p.length > 0);
  if (parts.length >= 3) {
    const rt = parts[parts.length - 2]!;
    const id = parts[parts.length - 1]!;
    const first = rt.charCodeAt(0);
    if (first >= 65 && first <= 90 && id.length > 0) {
      return `${rt}/${id}`;
    }
  }
  return null;
}

interface EntryNames { fullUrl: string | null; typeId: string | null; versionId: string | null }

/** The names a reference may use for an entry (matches Rust `EntryNames`). */
function entryNames(entry: any): EntryNames {
  const res = isPlainObject(entry) && isPlainObject(entry.resource) ? entry.resource : null;
  const rt = res && typeof res.resourceType === "string" && res.resourceType ? res.resourceType : null;
  const id = res && typeof res.id === "string" && res.id ? res.id : null;
  const meta = res && isPlainObject(res.meta) ? res.meta : null;
  return {
    fullUrl: isPlainObject(entry) && typeof entry.fullUrl === "string" && entry.fullUrl ? entry.fullUrl : null,
    typeId: rt && id ? `${rt}/${id}` : null,
    versionId: meta && typeof meta.versionId === "string" ? meta.versionId : null,
  };
}

function exactNames(n: EntryNames): string[] {
  const out: string[] = [];
  if (n.fullUrl) {
    out.push(n.fullUrl);
    const t = urlTypeIdTail(n.fullUrl);
    if (t) out.push(t);
  }
  if (n.typeId) out.push(n.typeId);
  return out;
}

/** `X/_history/V` -> [X, V]; anything else -> [itself, null] (matches Rust `split_history`). */
function splitHistory(r: string): [string, string | null] {
  const i = r.lastIndexOf("/_history/");
  if (i > 0) {
    const v = r.slice(i + "/_history/".length);
    if (v.length > 0 && !v.includes("/")) return [r.slice(0, i), v];
  }
  return [r, null];
}

function isEmptyObject(val: unknown): boolean {
  return isPlainObject(val) && Object.keys(val).length === 0;
}

/** Returns `true` for generated FHIR `Narrative` objects (`status === "generated"`), matching Rust `prepare.rs`. */
export function isAutoGeneratedNarrative(val: unknown): boolean {
  return isPlainObject(val) && val.status === "generated";
}

function isFhirNarrativeObject(val: unknown): boolean {
  return isPlainObject(val) && typeof val.status === "string";
}

interface InternalTransformCounts {
  droppedFullUrls: number;
  rewrittenRefs: number;
  strippedIds: number;
  keptIds: number;
  strippedEmptyMeta: number;
  strippedNarratives: number;
  preservedNarratives: number;
}

function rewriteRefsInValue(
  node: unknown,
  refMap: Map<string, string>,
  counts: InternalTransformCounts,
): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) rewriteRefsInValue(node[i], refMap, counts);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.reference === "string") {
    const target = refMap.get(obj.reference);
    if (target !== undefined && obj.reference !== target) {
      obj.reference = target;
      counts.rewrittenRefs++;
    }
  }
  for (const key of Object.keys(obj)) {
    const child = obj[key];
    if (child && typeof child === "object") rewriteRefsInValue(child, refMap, counts);
  }
}

function collectRefStrings(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) collectRefStrings(node[i], out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.reference === "string") {
    out.add(obj.reference);
  }
  for (const key of Object.keys(obj)) {
    const child = obj[key];
    if (child && typeof child === "object") collectRefStrings(child, out);
  }
}

function applyPrepareInPlace(bundle: any, policy: ResolvedPreparePolicy): InternalTransformCounts {
  const counts: InternalTransformCounts = {
    droppedFullUrls: 0,
    rewrittenRefs: 0,
    strippedIds: 0,
    keptIds: 0,
    strippedEmptyMeta: 0,
    strippedNarratives: 0,
    preservedNarratives: 0,
  };

  if (!isPlainObject(bundle) || bundle.resourceType !== "Bundle") return counts;

  if (policy.stripEmptyMeta && isEmptyObject(bundle.meta)) {
    delete bundle.meta;
    counts.strippedEmptyMeta++;
  }

  const entries = Array.isArray(bundle.entry) ? bundle.entry : null;
  if (!entries) return counts;

  // Entry identity after prepare(): an entry without `fullUrl` *is* `resource:{i}` (its position).
  // Every rewritten reference names its target that way; an entry that some reference names in a
  // form that cannot be rewritten keeps its `fullUrl` and `id`, so no reference dangles or changes.
  const names = entries.map(entryNames);
  const protectedEntries = new Set<number>();
  const refMap = new Map<string, string>();
  if (policy.refs === "resourceIndex") {
    const allRefs = new Set<string>();
    for (const entry of entries) if (isPlainObject(entry) && entry.resource !== undefined) collectRefStrings(entry.resource, allRefs);
    const nameOwner = new Map<string, number>();
    names.forEach((n, i) => { for (const k of exactNames(n)) if (!nameOwner.has(k)) nameOwner.set(k, i); });
    const pinned = new Map<string, number>();
    for (const r of [...allRefs].sort()) {
      if (r.startsWith("#") || nameOwner.has(r)) continue;
      const [base, ver] = splitHistory(r);
      let owner = nameOwner.get(base);
      if (owner === undefined) { const t = urlTypeIdTail(base); if (t) owner = nameOwner.get(t); }
      if (owner === undefined) continue;
      if (ver !== null && ver === names[owner]!.versionId) pinned.set(r, owner);
      else protectedEntries.add(owner);
    }
    for (const [k, i] of [...nameOwner, ...pinned]) if (!protectedEntries.has(i)) refMap.set(k, `resource:${i}`);
  }

  // Pass 2: Rewrite internal Reference.reference values & drop the fullUrl of unprotected entries
  if (policy.refs === "resourceIndex" && refMap.size > 0) {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (isPlainObject(entry) && entry.resource !== undefined) {
        rewriteRefsInValue(entry.resource, refMap, counts);
      }
    }
    for (let i = 0; i < entries.length; i++) {
      if (protectedEntries.has(i) || names[i]!.fullUrl === null) continue;
      const entry = entries[i];
      if (isPlainObject(entry) && Object.prototype.hasOwnProperty.call(entry, "fullUrl")) {
        delete entry.fullUrl;
        counts.droppedFullUrls++;
      }
    }
  }

  // Every reference string left after rewriting: an `id` any of them still names is kept.
  const protectedRefs = new Set<string>();
  if (policy.stripIds) {
    const left = new Set<string>();
    for (const entry of entries) if (isPlainObject(entry) && entry.resource !== undefined) collectRefStrings(entry.resource, left);
    for (const r of left) {
      if (r.startsWith("resource:") || r.startsWith("#")) continue;
      const base = splitHistory(r)[0];
      protectedRefs.add(base);
      const t = urlTypeIdTail(base);
      if (t) protectedRefs.add(t);
    }
  }

  // Pass 3: Per-entry resource cleanup (`stripIds`, `stripEmptyMeta`, `stripGeneratedNarratives`)
  const keepSet = new Set(policy.keepIdsFor);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!isPlainObject(entry) || !isPlainObject(entry.resource)) continue;
    const res = entry.resource;

    const rt = typeof res.resourceType === "string" ? res.resourceType : "";
    const id = typeof res.id === "string" ? res.id : "";
    if (id.length > 0) {
      const rel = `${rt}/${id}`;
      if (policy.stripIds && !keepSet.has(rt) && !protectedRefs.has(rel) && !protectedEntries.has(i)) {
        delete res.id;
        counts.strippedIds++;
      } else {
        counts.keptIds++;
      }
    }

    if (policy.stripEmptyMeta && isEmptyObject(res.meta)) {
      delete res.meta;
      counts.strippedEmptyMeta++;
    }

    if (isFhirNarrativeObject(res.text)) {
      if (policy.stripGeneratedNarratives && isAutoGeneratedNarrative(res.text)) {
        delete res.text;
        counts.strippedNarratives++;
      } else {
        counts.preservedNarratives++;
      }
    }
  }

  return counts;
}

function buildThinningReport(
  policy: ResolvedPreparePolicy,
  engine: "wasm" | "ts",
  originalBytes: number,
  preparedBytes: number,
  counts: InternalTransformCounts,
): ThinningReport {
  const changes: ThinningChangeItem[] = [];
  const receipts: string[] = [];

  if (counts.droppedFullUrls > 0 || counts.rewrittenRefs > 0) {
    const reason =
      "Rewrote internal references to compact resource:0..N-1 indices and dropped redundant entry.fullUrl fields";
    changes.push({
      category: "refs",
      action: "compact-resource-index-refs",
      count: counts.droppedFullUrls + counts.rewrittenRefs,
      reason,
    });
    receipts.push(
      `Rewrote ${counts.rewrittenRefs} internal reference(s) to resource:N and dropped ${counts.droppedFullUrls} redundant entry fullUrl(s)`,
    );
  }

  if (counts.strippedIds > 0) {
    const keptSuffix =
      counts.keptIds > 0
        ? policy.keepIdsFor.length > 0
          ? ` (preserved ${counts.keptIds} for ${policy.keepIdsFor.join(", ")} / protected refs)`
          : ` (preserved ${counts.keptIds} referenced id(s))`
        : "";
    changes.push({
      category: "ids",
      action: "strip-resource-ids",
      count: counts.strippedIds,
      preservedCount: counts.keptIds,
      reason: `Stripped top-level resource.id fields${keptSuffix}; contained[].id preserved`,
    });
    receipts.push(`Stripped ${counts.strippedIds} top-level resource.id field(s)${keptSuffix}`);
  }

  if (counts.strippedEmptyMeta > 0) {
    changes.push({
      category: "meta",
      action: "strip-empty-meta",
      count: counts.strippedEmptyMeta,
      reason: "Removed empty meta: {} objects while preserving meta.profile, meta.tag, and meta.security",
    });
    receipts.push(`Removed ${counts.strippedEmptyMeta} empty meta object(s)`);
  }

  if (counts.strippedNarratives > 0) {
    const presSuffix =
      counts.preservedNarratives > 0
        ? ` (preserved ${counts.preservedNarratives} non-generated narrative(s))`
        : "";
    changes.push({
      category: "narratives",
      action: "strip-generated-narratives",
      count: counts.strippedNarratives,
      preservedCount: counts.preservedNarratives,
      reason: `Stripped auto-generated FHIR narratives (status: generated)${presSuffix}`,
    });
    receipts.push(`Stripped ${counts.strippedNarratives} auto-generated narrative(s)${presSuffix}`);
  }

  const changed = changes.length > 0 || preparedBytes !== originalBytes;
  const mode: ThinningReport["mode"] = isVerbatimPolicy(policy)
    ? "verbatim"
    : changed
      ? "prepared"
      : "verbatim";

  return {
    mode,
    policy,
    engine,
    changed,
    originalBytes,
    preparedBytes,
    savedBytes: originalBytes - preparedBytes,
    droppedFullUrls: counts.droppedFullUrls,
    rewrittenEntries: counts.droppedFullUrls,
    rewrittenRefs: counts.rewrittenRefs,
    strippedIds: counts.strippedIds,
    keptIds: counts.keptIds,
    strippedEmptyMeta: counts.strippedEmptyMeta,
    strippedNarratives: counts.strippedNarratives,
    preservedNarratives: counts.preservedNarratives,
    changes,
    receipts,
  };
}

/**
 * Pure-TS synchronous issuer-side bundle preparation returning `{ bundle, thinningReport }`.
 * Never mutates the input object. Matches Rust `shc2_prepare` 1-to-1 on both bare FHIR Bundles
 * and `{ bundle, shlink? }` envelopes.
 */
export function prepareBundleSync<T = any>(doc: T, policy?: PreparePolicy): PrepareBundleResult<T> {
  const resolved = resolvePreparePolicy(policy);
  const originalBytes = utf8Len(JSON.stringify(doc));
  const cloned = deepClone(doc) as any;

  const targetBundle =
    isPlainObject(cloned) &&
    !Object.prototype.hasOwnProperty.call(cloned, "resourceType") &&
    isPlainObject(cloned.bundle)
      ? cloned.bundle
      : cloned;

  const counts = applyPrepareInPlace(targetBundle, resolved);
  const preparedBytes = utf8Len(JSON.stringify(cloned));

  return {
    bundle: cloned,
    thinningReport: buildThinningReport(resolved, "ts", originalBytes, preparedBytes, counts),
  };
}

/**
 * Issuer-side FHIR Bundle preparation backed by `shc2-merkle-encode.wasm`'s `shc2_prepare`
 * when `opts.wasmEncoder` is supplied, with an identical pure-TS fallback otherwise.
 */
export function prepareBundle<T = any>(
  doc: T,
  policy?: PreparePolicy,
  opts?: PrepareBundleOptions,
): PrepareBundleResult<T> {
  const resolved = resolvePreparePolicy(policy);

  // Compute exact transparent counts via pure-TS pass (also serves as fallback).
  const tsResult = prepareBundleSync(doc, resolved);

  if (!opts?.wasmEncoder || isVerbatimPolicy(resolved)) {
    return tsResult;
  }

  const wasmOut = opts.wasmEncoder.prepareBundle(doc, resolved);
  const originalBytes = tsResult.thinningReport.originalBytes;
  const preparedBytes = utf8Len(wasmOut.text);

  return {
    bundle: wasmOut.doc as T,
    thinningReport: {
      ...tsResult.thinningReport,
      engine: "wasm",
      preparedBytes,
      savedBytes: originalBytes - preparedBytes,
    },
  };
}
