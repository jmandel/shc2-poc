// Sender-side budget steps for `cgm-agp` (`CgmRecord`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { CgmReading, CgmRecord } from "./model.d.ts";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

function cloneRecord(model: CgmRecord): CgmRecord {
  return structuredClone(model);
}

function retainLastDays(model: CgmRecord, days: number): { model: CgmRecord; changed: boolean; receipt: string } {
  const next = cloneRecord(model);
  const readings = next.readings;
  if (readings.length <= 1) {
    return { model: next, changed: false, receipt: `Trace already spans <= ${days} days` };
  }
  const firstMs = Date.parse(readings[0]!.time);
  const lastMs = Date.parse(readings[readings.length - 1]!.time);
  const windowMs = days * MS_PER_DAY;
  if (lastMs - firstMs <= windowMs) {
    return { model: next, changed: false, receipt: `Trace already spans <= ${days} days` };
  }
  const cutoffMs = lastMs - windowMs;
  const kept = readings.filter((r) => Date.parse(r.time) >= cutoffMs);
  if (kept.length === readings.length || kept.length === 0) {
    return { model: next, changed: false, receipt: `Trace already spans <= ${days} days` };
  }
  const dropped = readings.length - kept.length;
  next.readings = kept;
  return {
    model: next,
    changed: true,
    receipt: `Retained last ${days} days (${kept.length} of ${readings.length} readings; dropped ${dropped})`,
  };
}

function isExcursion(mgdl: number): boolean {
  return mgdl < 70 || mgdl > 250;
}

/**
 * TIR-boundary-aligned quantization:
 * - `< 90 mg/dL`: exact 1 mg/dL (0 hypoglycemia / low-range error)
 * - `90..=180 mg/dL`: step 3 anchored at 90 (`90, 93, ..., 180`; stays inside target range)
 * - `181..=250 mg/dL`: step 4 anchored at 181 (`181, 185, ..., 249`; stays inside high range)
 * - `251..=600 mg/dL`: step 5 anchored at 251 (`251, 256, ..., 596`; stays inside very-high range)
 */
function quantizeTirSafe(mgdl: number): number {
  if (mgdl < 90) return mgdl;
  if (mgdl <= 180) return 90 + Math.round((mgdl - 90) / 3) * 3;
  if (mgdl <= 250) return 181 + Math.round((mgdl - 181) / 4) * 4;
  return 251 + Math.min(69, Math.round((mgdl - 251) / 5)) * 5;
}

export const BUDGET_STEPS: readonly BudgetStep<CgmRecord>[] = [
  {
    id: "thin-14d-window",
    label: "Keep last 14 days",
    description: "Retain the standard ATTD 14-day Ambulatory Glucose Profile window when a trace spans longer than 14 days.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      return retainLastDays(model, 14);
    },
  },
  {
    id: "thin-7d-window",
    label: "Keep last 7 days",
    description: "Retain the most recent 7 days of glucose readings when a trace spans longer than 7 days.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      return retainLastDays(model, 7);
    },
  },
  {
    id: "thin-15m-preserve-excursions",
    label: "15-min cadence (preserve excursions)",
    description: "Thin in-range readings to >= 15-minute cadence while keeping every hypoglycemia (< 70 mg/dL) and hyperglycemia (> 250 mg/dL) reading intact.",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      const readings = next.readings;
      if (readings.length <= 2) {
        return {
          model: next,
          changed: false,
          receipt: "Readings already at >= 15-minute cadence (excursions preserved)",
        };
      }
      const lastIdx = readings.length - 1;
      const kept: CgmReading[] = [];
      let lastNormalMs: number | null = null;
      let preservedExcursions = 0;

      for (let i = 0; i < readings.length; i++) {
        const r = readings[i]!;
        const excursion = isExcursion(r.mgdl);
        if (excursion) {
          kept.push(r);
          preservedExcursions++;
          continue;
        }
        const tMs = Date.parse(r.time);
        if (i === 0 || i === lastIdx) {
          kept.push(r);
          if (lastNormalMs === null) {
            lastNormalMs = tMs;
          }
          continue;
        }
        if (lastNormalMs === null || tMs - lastNormalMs >= 15 * MS_PER_MINUTE) {
          kept.push(r);
          lastNormalMs = tMs;
        }
      }

      const dropped = readings.length - kept.length;
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: "Readings already at >= 15-minute cadence (excursions preserved)",
        };
      }

      next.readings = kept;
      if (next.nominalIntervalMin < 15) {
        next.nominalIntervalMin = 15;
      }
      return {
        model: next,
        changed: true,
        receipt: `Thinned ${dropped} in-range readings to 15-minute cadence (${kept.length} kept, ${preservedExcursions} excursion points preserved)`,
      };
    },
  },
  {
    id: "thin-tir-exact-step3",
    label: "TIR-exact quantization (>= 90 mg/dL)",
    description: "Quantize readings >= 90 mg/dL into TIR-boundary-aligned bins ([90..180] step 3, [181..250] step 4, [251..600] step 5) while keeping < 90 mg/dL exact 1 mg/dL.",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      let modified = 0;
      for (const r of next.readings) {
        const q = quantizeTirSafe(r.mgdl);
        if (q !== r.mgdl) {
          r.mgdl = q;
          modified++;
        }
      }
      if (modified === 0) {
        return {
          model: next,
          changed: false,
          receipt: "All readings >= 90 mg/dL already aligned to TIR-safe quantization bins",
        };
      }
      return {
        model: next,
        changed: true,
        receipt: `Quantized ${modified} of ${next.readings.length} readings >= 90 mg/dL into TIR-boundary-aligned bins (0 hypo error, 0.00% TIR drift)`,
      };
    },
  },
];
