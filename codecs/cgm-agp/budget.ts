// Sender-side budget steps for `cgm-agp` (`CgmCardContents`: `{ bundle: Shc2CgmAgpBundle, shlink?: ShlInput }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  CgmCardContents,
  Shc2CgmAgpBundleEntry,
  Shc2CgmAgpSensorReading,
} from "./types.ts";
import { CGM_PROVENANCE_TAG, computeSummaryMetrics, SHC2_CGM_PROFILES } from "./test-helpers.ts";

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
  summaries: Shc2CgmAgpBundleEntry[];
  readings: Array<Shc2CgmAgpBundleEntry & { resource: Shc2CgmAgpSensorReading }>;
} {
  const primaryNonReadings: Shc2CgmAgpBundleEntry[] = [];
  const summaries: Shc2CgmAgpBundleEntry[] = [];
  const readings: Array<Shc2CgmAgpBundleEntry & { resource: Shc2CgmAgpSensorReading }> = [];
  for (const e of entries) {
    if (isReadingEntry(e)) {
      readings.push(e);
    } else if (isDerivedSummaryEntry(e)) {
      summaries.push(e);
    } else {
      primaryNonReadings.push(e);
    }
  }
  return { primaryNonReadings, summaries, readings };
}

/**
 * Keeps only the readings in `kept`; every other entry stays in place. Supplied summary Observations
 * stay: they describe the period in their effectivePeriod. Nothing in the closed profiles references a
 * reading (summaries have no derivedFrom), so dropping readings leaves no dangling reference.
 */
function keepReadings(
  entries: Shc2CgmAgpBundleEntry[],
  kept: ReadonlySet<Shc2CgmAgpBundleEntry>,
): Shc2CgmAgpBundleEntry[] {
  return entries.filter((e) => !isReadingEntry(e) || kept.has(e));
}

function summaryReceipt(summaries: readonly Shc2CgmAgpBundleEntry[]): string {
  return summaries.length > 0
    ? `; kept ${summaries.length} supplied summary Observation(s) unchanged (they still describe their own effectivePeriod)`
    : "";
}

function retainLastDays(
  model: CgmCardContents,
  days: number,
): { model: CgmCardContents; changed: boolean; receipt: string } {
  const next = cloneCard(model);
  const { summaries, readings } = splitEntries(next.bundle.entry);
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
  next.bundle.entry = keepReadings(next.bundle.entry, new Set(kept));
  return {
    model: next,
    changed: true,
    receipt: `Kept readings from the last ${days} days (${kept.length} of ${readings.length}; dropped ${dropped})${summaryReceipt(summaries)}`,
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
      "Keep only readings within 14 days of the newest reading (the standard ATTD AGP window). Supplied AGP summary Observations are kept unchanged: they still describe the period in their effectivePeriod.",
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
      "Keep only readings within 7 days of the newest reading. Supplied AGP summary Observations are kept unchanged: they still describe the period in their effectivePeriod.",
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
      "Round readings of 90 mg/dL or more to steps of 3 (90-180), 4 (181-250) or 5 (251-600) mg/dL, so no reading moves to another time-in-range band; readings below 90 mg/dL stay exact. Mean, GMI and CV computed from the rounded readings can shift slightly. Supplied AGP summary Observations are kept unchanged (they describe the unrounded readings).",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const { readings } = splitEntries(next.bundle.entry);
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
          receipt: "All readings of 90 mg/dL or more are already on band-aligned steps",
        };
      }
      return {
        model: next,
        changed: true,
        receipt: `Rounded ${modified} of ${readings.length} readings of 90 mg/dL or more to band-aligned steps; no reading changed time-in-range band`,
      };
    },
  },
  {
    id: "thin-15m-uniform",
    label: "Uniform 15-min cadence",
    description:
      "Keep the first and last reading and otherwise only readings at least 15 minutes after the previously kept one. For evenly sampled traces, time-in-range percentages from the remaining readings stay close to the full trace's. Supplied AGP summary Observations are kept unchanged.",
    lossKind: "coarsening",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const { summaries, readings } = splitEntries(next.bundle.entry);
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

      next.bundle.entry = keepReadings(next.bundle.entry, new Set(kept));
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} readings so kept readings are at least 15 minutes apart (${kept.length} kept)${summaryReceipt(summaries)}`,
      };
    },
  },
  {
    id: "thin-summary-only",
    label: "ATTD 7-metric summary only",
    description:
      "Remove all glucose readings, leaving the 7 AGP summary Observations (summary panel, mean glucose, 5-band time in ranges, GMI, CV, days of wear, sensor active %). If the card already holds all 7 supplied summaries, they are kept as they are. Otherwise this step computes the 7 from the card's readings (replacing any incomplete supplied set) and tags them codec-provenance#codec-derived.",
    lossKind: "coarsening",
    clinicalRisk: "high",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const { primaryNonReadings, summaries, readings } = splitEntries(next.bundle.entry);
      if (readings.length === 0) {
        return {
          model: next,
          changed: false,
          receipt: "Card is already in ATTD 7-metric summary-only mode",
        };
      }
      const suppliedCodes = new Set(summaries.map(getObsLoincCode));
      if (summaries.length === DERIVED_SUMMARY_LOINC.size && suppliedCodes.size === DERIVED_SUMMARY_LOINC.size) {
        next.bundle.entry = next.bundle.entry.filter((e) => !isReadingEntry(e));
        return {
          model: next,
          changed: true,
          receipt: `Removed ${readings.length} glucose readings; kept the 7 supplied AGP summary Observations unchanged`,
        };
      }

      const m = computeSummaryMetrics(next);
      const patEntry = primaryNonReadings.find((e) => e.resource.resourceType === "Patient");
      const patRef = patEntry?.fullUrl ?? "resource:0";
      // fullUrls for the 7 new entries that no remaining entry uses.
      const usedFullUrls = new Set(primaryNonReadings.map((e) => e.fullUrl));
      const summaryIds: string[] = [];
      for (let n = primaryNonReadings.length; summaryIds.length < 7; n++) {
        if (!usedFullUrls.has(`resource:${n}`)) summaryIds.push(String(n));
      }
      const fullUrls = summaryIds.map((id) => `resource:${id}`);
      const derivedMeta = (profile: string) => ({ profile: [profile], tag: [{ ...CGM_PROVENANCE_TAG }] });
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
          fullUrl: fullUrls[0]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[0]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.summary),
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
            hasMember: [1, 2, 3, 4, 5, 6].map((k) => ({ reference: fullUrls[k]! })),
          },
        },
        {
          fullUrl: fullUrls[1]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[1]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.meanGlucose),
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
          fullUrl: fullUrls[2]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[2]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.timesInRanges),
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
          fullUrl: fullUrls[3]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[3]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.gmi),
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
          fullUrl: fullUrls[4]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[4]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.cv),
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
          fullUrl: fullUrls[5]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[5]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.daysOfWear),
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
          fullUrl: fullUrls[6]!,
          resource: {
            resourceType: "Observation",
            id: summaryIds[6]!,
            meta: derivedMeta(SHC2_CGM_PROFILES.sensorActivePercentage),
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
        receipt: `Replaced ${readings.length} glucose readings with 7 AGP summary Observations computed from them (${m.daysOfWear}d, mean ${(m.meanMgDlTenths / 10).toFixed(1)} mg/dL, TIR ${(m.targetPctTenths / 10).toFixed(1)}%)${summaries.length > 0 ? `; removed ${summaries.length} supplied summary Observation(s) that did not form a complete set of 7` : ""}`,
      };
    },
  },
];
