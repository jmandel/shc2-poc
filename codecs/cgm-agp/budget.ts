// Sender-side budget steps for `cgm-agp` (`CgmCardContents`: `{ bundle: Shc2CgmAgpBundle, shlink?: ShlInput }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  CgmCardContents,
  Shc2CgmAgpBundleEntry,
  Shc2CgmAgpSensorReading,
} from "./model.d.ts";
import { computeSummaryMetrics, SHC2_CGM_PROFILES } from "./test-helpers.ts";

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
  {
    id: "thin-summary-only",
    label: "ATTD 7-metric summary only",
    description:
      "Replace raw glucose readings with the exact 7-metric ATTD/HL7 CGM IG 1.0.0 Ambulatory Glucose Profile summary (mean, TIR 5-band, GMI, CV, days of wear, sensor active %) for ultra-compact V11-L cards.",
    lossKind: "coarsening",
    clinicalRisk: "high",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const { primaryNonReadings, readings } = splitEntries(next.bundle.entry);
      if (readings.length === 0) {
        return {
          model: next,
          changed: false,
          receipt: "Card is already in ATTD 7-metric summary-only mode",
        };
      }
      const m = computeSummaryMetrics(next);
      const patEntry = primaryNonReadings.find((e) => e.resource.resourceType === "Patient");
      const patRef = patEntry?.fullUrl ?? "resource:0";
      const baseIdx = primaryNonReadings.length;
      const labCat = [
        {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/observation-category" as const,
              code: "laboratory" as const,
              display: "Laboratory",
            },
          ],
        },
      ];
      const period = { start: m.periodStart, end: m.periodEnd };
      const summaryEntries: Shc2CgmAgpBundleEntry[] = [
        {
          fullUrl: `resource:${baseIdx}`,
          resource: {
            resourceType: "Observation",
            id: "cgm-summary",
            meta: { profile: [SHC2_CGM_PROFILES.summary] },
            status: "final",
            category: labCat,
            code: {
              coding: [
                {
                  system: "http://loinc.org",
                  code: "107931-8",
                  display: "Continuous glucose monitoring summary panel - Reporting Period",
                },
              ],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            hasMember: [1, 2, 3, 4, 5, 6].map((k) => ({ reference: `resource:${baseIdx + k}` })),
          },
        },
        {
          fullUrl: `resource:${baseIdx + 1}`,
          resource: {
            resourceType: "Observation",
            id: "mean-glucose-mass-per-volume",
            meta: { profile: [SHC2_CGM_PROFILES.meanGlucose] },
            status: "final",
            category: labCat,
            code: {
              coding: [
                {
                  system: "http://loinc.org",
                  code: "97507-8",
                  display: "Average glucose [Mass/volume] in Interstitial fluid during Reporting Period",
                },
              ],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            valueQuantity: {
              value: m.meanMgDlTenths / 10,
              unit: "mg/dl",
              system: "http://unitsofmeasure.org",
              code: "mg/dL",
            },
          },
        },
        {
          fullUrl: `resource:${baseIdx + 2}`,
          resource: {
            resourceType: "Observation",
            id: "times-in-ranges",
            meta: { profile: [SHC2_CGM_PROFILES.timesInRanges] },
            status: "final",
            category: labCat,
            code: {
              coding: [
                {
                  system: "http://loinc.org",
                  code: "106793-3",
                  display: "Continuous glucose monitoring time in ranges panel",
                },
              ],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            component: [
              {
                code: {
                  coding: [
                    {
                      system: "http://loinc.org",
                      code: "104642-4",
                      display: "Time below range, very low in Reporting Period Interstitial fluid by calculation",
                    },
                  ],
                },
                valueQuantity: { value: m.veryLowPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              },
              {
                code: {
                  coding: [
                    {
                      system: "http://loinc.org",
                      code: "104641-6",
                      display: "Time below range, low in Reporting Period Interstitial fluid by calculation",
                    },
                  ],
                },
                valueQuantity: { value: m.lowPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              },
              {
                code: {
                  coding: [
                    {
                      system: "http://loinc.org",
                      code: "97510-2",
                      display: "Glucose measurements in range out of Total glucose measurements during reporting period",
                    },
                  ],
                },
                valueQuantity: { value: m.targetPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              },
              {
                code: {
                  coding: [
                    {
                      system: "http://loinc.org",
                      code: "104640-8",
                      display: "Time above range, high in Reporting Period Interstitial fluid by calculation",
                    },
                  ],
                },
                valueQuantity: { value: m.highPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              },
              {
                code: {
                  coding: [
                    {
                      system: "http://loinc.org",
                      code: "104639-0",
                      display: "Time above range, very high in Reporting Period Interstitial fluid by calculation",
                    },
                  ],
                },
                valueQuantity: { value: m.veryHighPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              },
            ],
          },
        },
        {
          fullUrl: `resource:${baseIdx + 3}`,
          resource: {
            resourceType: "Observation",
            id: "gmi",
            meta: { profile: [SHC2_CGM_PROFILES.gmi] },
            status: "final",
            category: labCat,
            code: {
              coding: [{ system: "http://loinc.org", code: "97506-0", display: "Glucose management indicator" }],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            valueQuantity: { value: m.gmiPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
          },
        },
        {
          fullUrl: `resource:${baseIdx + 4}`,
          resource: {
            resourceType: "Observation",
            id: "cv",
            meta: { profile: [SHC2_CGM_PROFILES.cv] },
            status: "final",
            category: labCat,
            code: {
              coding: [
                {
                  system: "http://loinc.org",
                  code: "104638-2",
                  display: "Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation",
                },
              ],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            valueQuantity: { value: m.cvPctTenths / 10, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
          },
        },
        {
          fullUrl: `resource:${baseIdx + 5}`,
          resource: {
            resourceType: "Observation",
            id: "days-of-wear",
            meta: { profile: [SHC2_CGM_PROFILES.daysOfWear] },
            status: "final",
            category: labCat,
            code: {
              coding: [
                {
                  system: "http://loinc.org",
                  code: "104636-6",
                  display: "Days continuous glucose monitor device worn [#] Reporting Period Estimated",
                },
              ],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            valueQuantity: { value: m.daysOfWear, unit: "days", system: "http://unitsofmeasure.org", code: "d" },
          },
        },
        {
          fullUrl: `resource:${baseIdx + 6}`,
          resource: {
            resourceType: "Observation",
            id: "sensor-active-percentage",
            meta: { profile: [SHC2_CGM_PROFILES.sensorActivePercentage] },
            status: "final",
            category: labCat,
            code: {
              coding: [
                {
                  system: "http://loinc.org",
                  code: "104637-4",
                  display: "Percentage of time continuous glucose monitor device worn Reporting Period Calculated",
                },
              ],
            },
            subject: { reference: patRef },
            effectivePeriod: period,
            valueQuantity: {
              value: m.sensorActivePctTenths / 10,
              unit: "%",
              system: "http://unitsofmeasure.org",
              code: "%",
            },
          },
        },
      ];
      next.bundle.entry = [...primaryNonReadings, ...summaryEntries];
      return {
        model: next,
        changed: true,
        receipt: `Collapsed ${readings.length} raw glucose readings to ATTD 7-metric summary-only AGP (${m.daysOfWear}d, mean ${(m.meanMgDlTenths / 10).toFixed(1)} mg/dL, TIR ${(m.targetPctTenths / 10).toFixed(1)}%)`,
      };
    },
  },
];
