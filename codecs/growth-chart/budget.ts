// Sender-side budget steps for `growth-chart` (`GrowthChart`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { GrowthChart } from "./model.d.ts";

function cloneChart(model: GrowthChart): GrowthChart {
  return structuredClone(model);
}

export const BUDGET_STEPS: readonly BudgetStep<GrowthChart>[] = [
  {
    id: "drop-visit-notes",
    label: "Drop visit notes",
    description: "Remove optional free-text clinical notes attached to individual pediatric growth visits.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneChart(model);
      let dropped = 0;
      for (const v of next.visits) {
        if (v.note !== undefined) {
          delete v.note;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No visit notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} visit note(s)`,
      };
    },
  },
  {
    id: "keep-key-age-checkpoints",
    label: "Keep key age checkpoints",
    description: "When more than 12 visits exist, retain the first measurement, the last 6 measurements, and 1 measurement per calendar year in between.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneChart(model);
      const visits = [...next.visits].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      if (visits.length <= 12) {
        return {
          model: next,
          changed: false,
          receipt: `Chart already has ${visits.length} visit(s) (<= 12)`,
        };
      }

      const keep = new Set<number>();
      keep.add(0);
      const tailStart = Math.max(0, visits.length - 6);
      for (let i = tailStart; i < visits.length; i++) {
        keep.add(i);
      }

      const coveredYears = new Set<string>();
      for (const idx of keep) {
        coveredYears.add(visits[idx]!.date.slice(0, 4));
      }

      for (let i = 1; i < tailStart; i++) {
        const yr = visits[i]!.date.slice(0, 4);
        if (!coveredYears.has(yr)) {
          keep.add(i);
          coveredYears.add(yr);
        }
      }

      const kept = visits.filter((_, i) => keep.has(i));
      const dropped = visits.length - kept.length;
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: `All ${visits.length} visits are already key age checkpoints`,
        };
      }
      next.visits = kept;
      return {
        model: next,
        changed: true,
        receipt: `Retained ${kept.length} key age checkpoint visit(s) (first, last 6, and 1/calendar year; dropped ${dropped})`,
      };
    },
  },
];
