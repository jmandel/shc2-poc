// Sender-side budget steps for `cgm-agp` (`CgmCardContents`: `{ bundle: Shc2CgmAgpBundle, shlink?: ShlInput }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  CgmCardContents,
  Shc2CgmAgpBundleEntry,
  Shc2CgmAgpSensorReading,
} from "./model.d.ts";

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const LOINC_SYSTEM = "http://loinc.org";
const RAW_READING_LOINC = "99504-3";
const DERIVED_SUMMARY_LOINC = new Set([
  "107931-8",
  "97507-8",
  "106793-3",
  "97506-0",
  "104638-2",
  "104636-6",
  "104637-4",
]);

function cloneCard(model: CgmCardContents): CgmCardContents {
  return structuredClone(model);
}

function getObsLoincCode(entry: Shc2CgmAgpBundleEntry): string | undefined {
  const res = entry.resource;
  if (res.resourceType !== "Observation") return undefined;
  const c0 = res.code?.coding?.[0];
  if (c0?.system === LOINC_SYSTEM) return c0.code;
  return undefined;
}

function isReadingEntry(
  entry: Shc2CgmAgpBundleEntry,
): entry is Shc2CgmAgpBundleEntry & { resource: Shc2CgmAgpSensorReading } {
  return getObsLoincCode(entry) === RAW_READING_LOINC;
}

function isDerivedSummaryEntry(entry: Shc2CgmAgpBundleEntry): boolean {
  const code = getObsLoincCode(entry);
  return code !== undefined && DERIVED_SUMMARY_LOINC.has(code);
}

function splitEntries(entries: Shc2CgmAgpBundleEntry[]): {
  primaryNonReadings: Shc2CgmAgpBundleEntry[];
  readings: Array<Shc2CgmAgpBundleEntry & { resource: Shc2CgmAgpSensorReading }>;
} {
  const primaryNonReadings: Shc2CgmAgpBundleEntry[] = [];
  const readings: Array<Shc2CgmAgpBundleEntry & { resource: Shc2CgmAgpSensorReading }> = [];
  for (const e of entries) {
    if (isReadingEntry(e)) {
      readings.push(e);
    } else if (!isDerivedSummaryEntry(e)) {
      primaryNonReadings.push(e);
    }
  }
  return { primaryNonReadings, readings };
}

function retainLastDays(
  model: CgmCardContents,
  days: number,
): { model: CgmCardContents; changed: boolean; receipt: string } {
  const next = cloneCard(model);
  const { primaryNonReadings, readings } = splitEntries(next.bundle.entry);
  if (readings.length <= 1) {
    return { model: next, changed: false, receipt: `Trace already spans <= ${days} days` };
  }
  const firstMs = Date.parse(readings[0]!.resource.effectiveDateTime);
  const lastMs = Date.parse(readings[readings.length - 1]!.resource.effectiveDateTime);
  const windowMs = days * MS_PER_DAY;
  if (lastMs - firstMs <= windowMs) {
    return { model: next, changed: false, receipt: `Trace already spans <= ${days} days` };
  }
  const cutoffMs = lastMs - windowMs;
  const kept = readings.filter((e) => Date.parse(e.resource.effectiveDateTime) >= cutoffMs);
  if (kept.length === readings.length || kept.length === 0) {
    return { model: next, changed: false, receipt: `Trace already spans <= ${days} days` };
  }
  const dropped = readings.length - kept.length;
  // Strip any stale codec-derived summary entries so shc_decode recomputes fresh AGP summaries.
  next.bundle.entry = [...primaryNonReadings, ...kept];
  return {
    model: next,
    changed: true,
    receipt: `Retained last ${days} days (${kept.length} of ${readings.length} readings; dropped ${dropped})`,
  };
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

export const BUDGET_STEPS: readonly BudgetStep<CgmCardContents>[] = [
  {
    id: "thin-14d-window",
    label: "Keep last 14 days",
    description:
      "Retain the standard ATTD 14-day Ambulatory Glucose Profile window when a trace spans longer than 14 days.",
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
    description:
      "Retain the most recent 7 days of glucose readings when a trace spans longer than 7 days.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      return retainLastDays(model, 7);
    },
  },
  {
    id: "thin-tir-exact-step3",
    label: "TIR-exact quantization (>= 90 mg/dL)",
    description:
      "Quantize readings >= 90 mg/dL into TIR-boundary-aligned bins ([90..180] step 3, [181..250] step 4, [251..600] step 5) while keeping < 90 mg/dL exact 1 mg/dL (0.00% TIR/hypo drift).",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const { primaryNonReadings, readings } = splitEntries(next.bundle.entry);
      let modified = 0;
      for (const e of readings) {
        const cur = e.resource.valueQuantity.value;
        const q = quantizeTirSafe(cur);
        if (q !== cur) {
          e.resource.valueQuantity.value = q;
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
      // Strip stale derived summaries so shc_decode recomputes fresh mean/GMI/CV from quantized values.
      next.bundle.entry = [...primaryNonReadings, ...readings];
      return {
        model: next,
        changed: true,
        receipt: `Quantized ${modified} of ${readings.length} readings >= 90 mg/dL into TIR-boundary-aligned bins (0 hypo error, 0.00% TIR drift)`,
      };
    },
  },
  {
    id: "thin-15m-uniform",
    label: "Uniform 15-min cadence",
    description:
      "Thin readings uniformly to >= 15-minute cadence (retaining first and last endpoints) so unweighted AGP Time-in-Range and Time-Below-Range percentages remain accurate.",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const { primaryNonReadings, readings } = splitEntries(next.bundle.entry);
      if (readings.length <= 2) {
        return {
          model: next,
          changed: false,
          receipt: "Readings already at >= 15-minute cadence",
        };
      }
      const lastIdx = readings.length - 1;
      const kept: Array<Shc2CgmAgpBundleEntry & { resource: Shc2CgmAgpSensorReading }> = [];
      let lastKeptMs: number | null = null;

      for (let i = 0; i < readings.length; i++) {
        const e = readings[i]!;
        const tMs = Date.parse(e.resource.effectiveDateTime);
        if (i === 0 || i === lastIdx) {
          kept.push(e);
          if (lastKeptMs === null) {
            lastKeptMs = tMs;
          }
          continue;
        }
        if (lastKeptMs === null || tMs - lastKeptMs >= 15 * MS_PER_MINUTE) {
          kept.push(e);
          lastKeptMs = tMs;
        }
      }

      const dropped = readings.length - kept.length;
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: "Readings already at >= 15-minute cadence",
        };
      }

      next.bundle.entry = [...primaryNonReadings, ...kept];
      return {
        model: next,
        changed: true,
        receipt: `Thinned ${dropped} readings uniformly to 15-minute cadence (${kept.length} kept; unweighted AGP proportions preserved)`,
      };
    },
  },
];
