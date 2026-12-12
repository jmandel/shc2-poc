// Sender-side budget steps for `growth-chart` (`Shc2GrowthChartCardContents`: `{ bundle, shlink? }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  Shc2GrowthChartBundleEntry,
  Shc2GrowthChartCardContents,
  Shc2GrowthChartObservation,
} from "./types.ts";

const DIRECT_VISIT_LOINC_CODES = new Set(["8302-2", "29463-7", "9843-4", "85151-9"]);

function cloneCard(model: Shc2GrowthChartCardContents): Shc2GrowthChartCardContents {
  return structuredClone(model);
}

function obsCodes(obs: Shc2GrowthChartObservation): string[] {
  return (obs.code.coding ?? []).map((c) => c.code);
}

function isDirectVisitObs(
  entry: Shc2GrowthChartBundleEntry,
): entry is Shc2GrowthChartBundleEntry & {
  resource: Shc2GrowthChartObservation & { effectiveDateTime: string };
} {
  const r = entry.resource;
  if (r.resourceType !== "Observation" || typeof r.effectiveDateTime !== "string") return false;
  return obsCodes(r).some((c) => DIRECT_VISIT_LOINC_CODES.has(c));
}

function entryMatchesRef(entry: Shc2GrowthChartBundleEntry, ref: string): boolean {
  if (entry.fullUrl === ref) return true;
  const r = entry.resource;
  if (typeof r.id === "string" && `${r.resourceType}/${r.id}` === ref) return true;
  return false;
}

export const BUDGET_STEPS: readonly BudgetStep<Shc2GrowthChartCardContents>[] = [
  {
    id: "drop-visit-notes",
    label: "Drop visit notes",
    description:
      "Remove optional free-text clinical notes attached to individual pediatric growth Observations.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      let dropped = 0;
      for (const e of next.bundle.entry) {
        if (e.resource.resourceType === "Observation" && e.resource.note !== undefined) {
          delete e.resource.note;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No observation notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} observation note(s)`,
      };
    },
  },
  {
    id: "keep-key-age-checkpoints",
    label: "Keep key age checkpoints",
    description:
      "When more than 12 visit dates exist, keep the first visit, the last 6 visits, and 1 visit per calendar year in between. Drops the other visits' measurements and the derived BMI Observations whose derivedFrom points at a dropped measurement.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const distinctDates = new Set<string>();
      for (const e of next.bundle.entry) {
        if (isDirectVisitObs(e)) {
          distinctDates.add(e.resource.effectiveDateTime);
        }
      }

      const sortedDates = [...distinctDates].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (sortedDates.length <= 12) {
        return {
          model: next,
          changed: false,
          receipt: `Chart already has ${sortedDates.length} visit(s) (<= 12)`,
        };
      }

      const keepIdx = new Set<number>();
      keepIdx.add(0);
      const tailStart = Math.max(0, sortedDates.length - 6);
      for (let i = tailStart; i < sortedDates.length; i++) {
        keepIdx.add(i);
      }

      const coveredYears = new Set<string>();
      for (const idx of keepIdx) {
        coveredYears.add(sortedDates[idx]!.slice(0, 4));
      }
      for (let i = 1; i < tailStart; i++) {
        const yr = sortedDates[i]!.slice(0, 4);
        if (!coveredYears.has(yr)) {
          keepIdx.add(i);
          coveredYears.add(yr);
        }
      }

      const keptDates = new Set(sortedDates.filter((_, i) => keepIdx.has(i)));
      const droppedDates = sortedDates.length - keptDates.size;
      if (droppedDates === 0) {
        return {
          model: next,
          changed: false,
          receipt: `All ${sortedDates.length} visits are already key age checkpoints`,
        };
      }

      // Drop the measurements of pruned visits, then any entry whose derivedFrom points at a dropped
      // measurement (the derived BMI), so no reference dangles. Derived entries are not dropped otherwise.
      const droppedMeasurements = next.bundle.entry.filter(
        (e) => isDirectVisitObs(e) && !keptDates.has(e.resource.effectiveDateTime),
      );
      const derivesFromDropped = (e: Shc2GrowthChartBundleEntry): boolean => {
        if (e.resource.resourceType !== "Observation") return false;
        return (e.resource.derivedFrom ?? []).some((ref) =>
          droppedMeasurements.some((d) => entryMatchesRef(d, ref.reference)),
        );
      };
      const before = next.bundle.entry.length;
      let droppedDerived = 0;
      next.bundle.entry = next.bundle.entry.filter((e) => {
        if (isDirectVisitObs(e)) return keptDates.has(e.resource.effectiveDateTime);
        if (derivesFromDropped(e)) {
          droppedDerived++;
          return false;
        }
        return true;
      });
      const droppedMeasured = before - next.bundle.entry.length - droppedDerived;

      return {
        model: next,
        changed: true,
        receipt:
          `Retained ${keptDates.size} key age checkpoint visit(s) (first, last 6, and 1/calendar year); ` +
          `dropped ${droppedDates} visit(s): ${droppedMeasured} measurement(s)` +
          (droppedDerived > 0 ? ` and ${droppedDerived} derived BMI Observation(s) computed from them` : ""),
      };
    },
  },
];
