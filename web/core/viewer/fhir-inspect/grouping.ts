/**
 * web/core/viewer/fhir-inspect/grouping.ts — Layout of the inspector: clinical-category
 * sections → resourceType groups → (for high-volume types) code groups with stats, plus the
 * Composition-section outline for `document` Bundles.
 *
 * All O(n log n) at worst (sorting); no caps on data. Paging is a UI concern.
 *
 * ZERO React, ZERO DOM.
 */
import { percentile } from "../fhir-helpers.ts";
import type { BundleIndex } from "./bundle-index.ts";
import { ccText, dateText, isObj } from "./datatypes.ts";
import { CATEGORY_LABELS, CATEGORY_ORDER } from "./registry.ts";
import type { Category, ResourceSummary } from "./types.ts";

/** UI policy: a resourceType with at least this many resources is sub-grouped by code. */
export const CODE_GROUP_MIN_RESOURCES = 25;

export const TYPE_COLORS = [
  "#0E6FB8", "#1FA88E", "#6E4FA2", "#F09623", "#6FB43F", "#E5443B", "#5B6675", "#B0487A", "#2E8BA8",
] as const;

export interface CodeGroupStats {
  n: number;
  min: number;
  median: number;
  max: number;
  unit: string;
  /** True when some numeric values used a different unit (excluded from the stats). */
  mixedUnits: boolean;
}

export interface CodeGroupVM {
  key: string;
  label: string;
  count: number;
  /** Keys sorted newest first (undated last, then entry order). */
  keys: string[];
  dateFrom?: string;
  dateTo?: string;
  stats?: CodeGroupStats;
}

export interface TypeGroupVM {
  resourceType: string;
  anchorId: string;
  count: number;
  color: string;
  keys: string[];
  /** Present when the type is high-volume (≥ CODE_GROUP_MIN_RESOURCES). */
  codeGroups: CodeGroupVM[] | null;
}

export interface CategorySectionVM {
  category: Category;
  label: string;
  anchorId: string;
  count: number;
  types: TypeGroupVM[];
}

export interface OutlineNodeVM {
  title: string;
  code: string;
  /** Keys of in-bundle resources listed in section.entry (in order). */
  keys: string[];
  /** section.entry references that did not resolve inside the bundle. */
  unresolved: string[];
  emptyReason: string;
  children: OutlineNodeVM[];
}

export interface DocumentOutlineVM {
  compositionKey: string;
  title: string;
  nodes: OutlineNodeVM[];
  /** Resources not listed in any section (excluding the Composition itself). */
  unsectioned: string[];
}

export interface InspectorLayout {
  sections: CategorySectionVM[];
  typeCounts: { resourceType: string; count: number; color: string; anchorId: string }[];
  outline: DocumentOutlineVM | null;
  patientKey: string | null;
}

function byDateDesc(a: ResourceSummary, b: ResourceSummary, pos: Map<string, number>): number {
  const da = a.date?.iso ?? "";
  const db = b.date?.iso ?? "";
  if (da && db && da !== db) return da < db ? 1 : -1;
  if (da && !db) return -1;
  if (!da && db) return 1;
  return (pos.get(a.key) ?? 0) - (pos.get(b.key) ?? 0);
}

function codeGroupsOf(list: ResourceSummary[]): CodeGroupVM[] {
  const groups = new Map<string, ResourceSummary[]>();
  for (const s of list) {
    const k = s.group?.key || "(uncoded)";
    const g = groups.get(k);
    if (g) g.push(s);
    else groups.set(k, [s]);
  }
  const out: CodeGroupVM[] = [];
  for (const [key, members] of groups) {
    const label = members.find((m) => m.group?.label)?.group?.label ?? "Uncoded";
    const g: CodeGroupVM = { key, label, count: members.length, keys: members.map((m) => m.key) };
    const isos = members.map((m) => m.date?.iso).filter((d): d is string => Boolean(d)).sort();
    if (isos.length) {
      g.dateFrom = dateText(isos[0]!);
      g.dateTo = dateText(isos[isos.length - 1]!);
    }
    const nums = members.map((m) => m.numeric).filter((n): n is { value: number; unit: string } => n != null);
    if (nums.length) {
      const unitCounts = new Map<string, number>();
      for (const n of nums) unitCounts.set(n.unit, (unitCounts.get(n.unit) ?? 0) + 1);
      const unit = [...unitCounts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
      const vals = nums.filter((n) => n.unit === unit).map((n) => n.value).sort((a, b) => a - b);
      g.stats = {
        n: vals.length,
        min: vals[0]!,
        median: Math.round(percentile(vals, 0.5) * 100) / 100,
        max: vals[vals.length - 1]!,
        unit,
        mixedUnits: unitCounts.size > 1,
      };
    }
    out.push(g);
  }
  return out.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function outlineOf(bundle: any, index: BundleIndex, summaries: ResourceSummary[]): DocumentOutlineVM | null {
  if (bundle?.type !== "document") return null;
  const compEntry = index.entries.find((e) => e.resource?.resourceType === "Composition");
  if (!compEntry) return null;
  const comp = compEntry.resource;
  const listed = new Set<string>([compEntry.key]);
  const walk = (sections: any[]): OutlineNodeVM[] =>
    sections.filter(isObj).map((sec) => {
      const keys: string[] = [];
      const unresolved: string[] = [];
      for (const ref of Array.isArray(sec.entry) ? sec.entry : []) {
        const e = index.entryFor(String(ref?.reference ?? ""));
        if (e) {
          keys.push(e.key);
          listed.add(e.key);
        } else unresolved.push(String(ref?.reference ?? ref?.display ?? ""));
      }
      return {
        title: String(sec.title ?? (ccText(sec.code) || "Untitled section")),
        code: ccText(sec.code),
        keys,
        unresolved,
        emptyReason: ccText(sec.emptyReason),
        children: walk(Array.isArray(sec.section) ? sec.section : []),
      };
    });
  const nodes = walk(Array.isArray(comp.section) ? comp.section : []);
  // Subject / author / custodian etc. are reachable from the Composition card; list the rest.
  const unsectioned = summaries.filter((s) => !listed.has(s.key)).map((s) => s.key);
  return { compositionKey: compEntry.key, title: String(comp.title ?? "Document"), nodes, unsectioned };
}

export function buildLayout(bundle: any, index: BundleIndex, summaries: ResourceSummary[]): InspectorLayout {
  const pos = new Map(summaries.map((s, i) => [s.key, i]));
  const byType = new Map<string, ResourceSummary[]>();
  for (const s of summaries) {
    const list = byType.get(s.resourceType);
    if (list) list.push(s);
    else byType.set(s.resourceType, [s]);
  }
  const typeOrder = [...byType.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const colorOf = new Map(typeOrder.map(([rt], i) => [rt, TYPE_COLORS[i % TYPE_COLORS.length]!]));

  const sections: CategorySectionVM[] = [];
  for (const cat of CATEGORY_ORDER) {
    const types: TypeGroupVM[] = [];
    for (const [rt, list] of typeOrder) {
      if (list[0]!.category !== cat) continue;
      const sorted = [...list].sort((a, b) => byDateDesc(a, b, pos));
      types.push({
        resourceType: rt,
        anchorId: `rt-${rt.toLowerCase()}`,
        count: list.length,
        color: colorOf.get(rt)!,
        keys: sorted.map((s) => s.key),
        codeGroups: list.length >= CODE_GROUP_MIN_RESOURCES ? codeGroupsOf(sorted) : null,
      });
    }
    if (types.length) {
      // Patient first inside its category; otherwise by count.
      types.sort((a, b) => (a.resourceType === "Patient" ? -1 : b.resourceType === "Patient" ? 1 : 0));
      sections.push({
        category: cat,
        label: CATEGORY_LABELS[cat],
        anchorId: `cat-${cat}`,
        count: types.reduce((n, t) => n + t.count, 0),
        types,
      });
    }
  }
  return {
    sections,
    typeCounts: typeOrder.map(([rt, list]) => ({
      resourceType: rt,
      count: list.length,
      color: colorOf.get(rt)!,
      anchorId: `rt-${rt.toLowerCase()}`,
    })),
    outline: outlineOf(bundle, index, summaries),
    patientKey: summaries.find((s) => s.resourceType === "Patient")?.key ?? null,
  };
}
