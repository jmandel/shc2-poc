/**
 * web/core/viewer/fhir-inspect/index.ts — Public API of the Universal FHIR Inspector core.
 *
 *   const model = inspectBundle(bundle);      // O(n), memoised per bundle object
 *   const detail = detailFor(model, key);     // on expand, memoised per key
 *
 * ZERO React, ZERO DOM.
 */
import { BundleIndex } from "./bundle-index.ts";
import { buildDetail, buildSummary, titleFor } from "./registry.ts";
import { buildLayout, type InspectorLayout } from "./grouping.ts";
import type { ResourceDetail, ResourceSummary } from "./types.ts";

export interface InspectorModel extends InspectorLayout {
  index: BundleIndex;
  bundleType: string;
  timestamp: string;
  total: number;
  /** Summaries in Bundle.entry order. */
  summaries: ResourceSummary[];
  byKey: Map<string, ResourceSummary>;
  details: Map<string, ResourceDetail>;
}

const MODEL_CACHE = new WeakMap<object, InspectorModel>();

export function inspectBundle(bundle: any): InspectorModel {
  if (bundle && typeof bundle === "object") {
    const hit = MODEL_CACHE.get(bundle);
    if (hit) return hit;
  }
  const index = new BundleIndex(bundle, titleFor);
  const summaries = index.entries.map((e) => buildSummary(e, index));
  const byKey = new Map(summaries.map((s) => [s.key, s]));
  const model: InspectorModel = {
    index,
    bundleType: String(bundle?.type ?? "collection"),
    timestamp: typeof bundle?.timestamp === "string" ? bundle.timestamp : "",
    total: summaries.length,
    summaries,
    byKey,
    details: new Map(),
    ...buildLayout(bundle, index, summaries),
  };
  if (bundle && typeof bundle === "object") MODEL_CACHE.set(bundle, model);
  return model;
}

export function detailFor(model: InspectorModel, key: string): ResourceDetail | null {
  const hit = model.details.get(key);
  if (hit) return hit;
  const entry = model.index.get(key);
  const summary = model.byKey.get(key);
  if (!entry || !summary) return null;
  const detail = buildDetail(entry.resource, model.index, summary);
  model.details.set(key, detail);
  return detail;
}

/** Lower-cased text used by the inspector's filter box. */
export function searchText(s: ResourceSummary): string {
  return [s.resourceType, s.id, s.title, s.subtitle, s.headline, s.group?.label, s.status?.text, s.date?.text]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export type { InspectorLayout } from "./grouping.ts";
export * from "./types.ts";
export { CATEGORY_LABELS, CATEGORY_ORDER, categoryOf, registeredTypes, templateFor } from "./registry.ts";
