// Sender-side budget steps for `eye-exam` (`EyeExamRecord`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { EyeExamRecord, EyeExamVisit, EyePrescription } from "./model.d.ts";

function cloneRecord(model: EyeExamRecord): EyeExamRecord {
  return structuredClone(model);
}

function compareVisitsChronologically(a: EyeExamVisit, b: EyeExamVisit): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const aTime = a.timeHhMm ?? "";
  const bTime = b.timeHhMm ?? "";
  if (aTime !== bTime) return aTime < bTime ? -1 : 1;
  return 0;
}

function latestPrescription(prescriptions: EyePrescription[]): EyePrescription {
  let best = prescriptions[0]!;
  for (let i = 1; i < prescriptions.length; i++) {
    const candidate = prescriptions[i]!;
    if (candidate.dateWritten >= best.dateWritten) {
      best = candidate;
    }
  }
  return best;
}

export const BUDGET_STEPS: readonly BudgetStep<EyeExamRecord>[] = [
  {
    id: "drop-visit-and-rx-notes",
    label: "Drop visit and prescription notes",
    description: "Remove optional clinical notes on exam visits and dispensing notes on optical lens specifications.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      let visitNotes = 0;
      let rxNotes = 0;

      for (const v of next.visits) {
        if (v.note !== undefined) {
          delete v.note;
          visitNotes++;
        }
      }
      for (const rx of next.prescriptions ?? []) {
        for (const spec of rx.lensSpecifications) {
          if (spec.note !== undefined) {
            delete spec.note;
            rxNotes++;
          }
        }
      }

      if (visitNotes + rxNotes === 0) {
        return { model: next, changed: false, receipt: "No visit or prescription notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${visitNotes} visit note(s) and ${rxNotes} lens specification note(s)`,
      };
    },
  },
  {
    id: "keep-last-3-visits",
    label: "Keep last 3 exam visits",
    description: "Retain the 3 most recent longitudinal eye exam visits while preserving all prescriptions and baseline parameters.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      if (next.visits.length <= 3) {
        return {
          model: next,
          changed: false,
          receipt: `Record already has ${next.visits.length} visit(s) (<= 3)`,
        };
      }
      const dropped = next.visits.length - 3;
      next.visits = [...next.visits].sort(compareVisitsChronologically).slice(-3);
      return {
        model: next,
        changed: true,
        receipt: `Retained last 3 visits (dropped ${dropped} older visit(s))`,
      };
    },
  },
  {
    id: "keep-latest-visit-and-rx",
    label: "Keep latest visit and prescription",
    description: "Retain only the most recent eye exam visit (when visits exist) and the most recent optical VisionPrescription (when multiple exist).",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      let droppedVisits = 0;
      let droppedRx = 0;

      if (next.visits.length > 1) {
        droppedVisits = next.visits.length - 1;
        next.visits = [...next.visits].sort(compareVisitsChronologically).slice(-1);
      }
      if (next.prescriptions && next.prescriptions.length > 1) {
        droppedRx = next.prescriptions.length - 1;
        next.prescriptions = [latestPrescription(next.prescriptions)];
      }

      if (droppedVisits + droppedRx === 0) {
        return {
          model: next,
          changed: false,
          receipt: "Record already has at most 1 visit and 1 prescription",
        };
      }
      return {
        model: next,
        changed: true,
        receipt: `Retained latest visit and prescription (dropped ${droppedVisits} older visit(s) and ${droppedRx} older prescription(s))`,
      };
    },
  },
];
