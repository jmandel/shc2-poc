// Sender-side budget steps for `oncology-mcode` (`OncologySummary`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { OncologySummary, SystemicRegimen } from "./model.d.ts";

function cloneSummary(model: OncologySummary): OncologySummary {
  return structuredClone(model);
}

function isActiveOrOnHold(regimen: SystemicRegimen): boolean {
  return regimen.status === "active" || regimen.status === "on-hold";
}

function regimenRecencyKey(regimen: SystemicRegimen): string {
  return regimen.endDate ?? regimen.startDate;
}

export const BUDGET_STEPS: readonly BudgetStep<OncologySummary>[] = [
  {
    id: "drop-optional-notes",
    label: "Drop optional regimen notes",
    description: "Remove optional cumulativeCardiotoxicNote text on systemic therapy regimens while retaining drug names, dates, statuses, and immunotherapy alerts.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneSummary(model);
      let dropped = 0;
      for (const reg of next.regimens ?? []) {
        if (reg.cumulativeCardiotoxicNote !== undefined) {
          delete reg.cumulativeCardiotoxicNote;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No optional regimen notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} optional regimen note(s)`,
      };
    },
  },
  {
    id: "keep-active-and-recent-regimens",
    label: "Keep active and most recent prior regimen",
    description: "When more than 3 systemic therapy regimens exist, retain all active/on-hold regimens plus the single most recent completed/stopped regimen.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneSummary(model);
      const regimens = next.regimens;
      if (!regimens || regimens.length <= 3) {
        return {
          model: next,
          changed: false,
          receipt: `Summary already has ${regimens?.length ?? 0} regimen(s) (<= 3)`,
        };
      }

      const keepIndices = new Set<number>();
      let bestHistoricalIdx: number | null = null;
      let bestHistoricalKey = "";
      let bestHistoricalStart = "";

      for (let i = 0; i < regimens.length; i++) {
        const r = regimens[i]!;
        if (isActiveOrOnHold(r)) {
          keepIndices.add(i);
          continue;
        }
        if (r.status === "completed" || r.status === "stopped") {
          const key = regimenRecencyKey(r);
          if (
            bestHistoricalIdx === null ||
            key > bestHistoricalKey ||
            (key === bestHistoricalKey && r.startDate >= bestHistoricalStart)
          ) {
            bestHistoricalIdx = i;
            bestHistoricalKey = key;
            bestHistoricalStart = r.startDate;
          }
        }
      }

      if (bestHistoricalIdx !== null) {
        keepIndices.add(bestHistoricalIdx);
      }

      const kept = regimens.filter((_, i) => keepIndices.has(i));
      const dropped = regimens.length - kept.length;
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: `All ${regimens.length} regimen(s) are already active/on-hold or the sole recent prior regimen`,
        };
      }
      next.regimens = kept;
      return {
        model: next,
        changed: true,
        receipt: `Retained ${kept.length} active/on-hold and most recent prior regimen(s) (dropped ${dropped} older regimen(s))`,
      };
    },
  },
];
