// Sender-side budget steps for `bp-smbp` (`BpSmbpRecord`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { BpReading, BpSmbpRecord } from "./model.d.ts";

const MS_PER_DAY = 86_400_000;

function cloneRecord(model: BpSmbpRecord): BpSmbpRecord {
  return structuredClone(model);
}

function retainLastDays(
  model: BpSmbpRecord,
  days: number,
): { model: BpSmbpRecord; changed: boolean; receipt: string } {
  const next = cloneRecord(model);
  const readings = next.readings;
  if (readings.length <= 1) {
    return { model: next, changed: false, receipt: `Log already spans <= ${days} days` };
  }
  const firstMs = Date.parse(readings[0]!.time);
  const lastMs = Date.parse(readings[readings.length - 1]!.time);
  const windowMs = days * MS_PER_DAY;
  if (lastMs - firstMs <= windowMs) {
    return { model: next, changed: false, receipt: `Log already spans <= ${days} days` };
  }
  const cutoffMs = lastMs - windowMs;
  const kept = readings.filter((r) => Date.parse(r.time) >= cutoffMs);
  if (kept.length === readings.length || kept.length === 0) {
    return { model: next, changed: false, receipt: `Log already spans <= ${days} days` };
  }
  const dropped = readings.length - kept.length;
  next.readings = kept;
  return {
    model: next,
    changed: true,
    receipt: `Retained last ${days} days (${kept.length} of ${readings.length} readings; dropped ${dropped})`,
  };
}

function isSittingOrDefault(reading: BpReading, model: BpSmbpRecord): boolean {
  const effective = reading.posture ?? model.defaultPosture;
  return effective === undefined || effective === "sitting";
}

function isCollapsibleSittingReading(reading: BpReading, model: BpSmbpRecord): boolean {
  return isSittingOrDefault(reading, model) && reading.irregularPulse !== true;
}

function amPmBlockKey(time: string): string {
  const day = time.slice(0, 10);
  const hour = Number(time.slice(11, 13));
  return `${day}|${hour < 12 ? "AM" : "PM"}`;
}

export const BUDGET_STEPS: readonly BudgetStep<BpSmbpRecord>[] = [
  {
    id: "drop-reading-notes",
    label: "Drop reading notes",
    description: "Remove optional free-text notes from individual blood pressure readings.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      let dropped = 0;
      for (const r of next.readings) {
        if (r.note !== undefined) {
          delete r.note;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No reading notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} reading note(s)`,
      };
    },
  },
  {
    id: "keep-last-30d",
    label: "Keep last 30 days",
    description: "Retain the most recent 30 days of home blood pressure readings.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      return retainLastDays(model, 30);
    },
  },
  {
    id: "keep-last-14d",
    label: "Keep last 14 days",
    description: "Retain the most recent 14 days of home blood pressure readings.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      return retainLastDays(model, 14);
    },
  },
  {
    id: "keep-one-am-pm-per-day",
    label: "One sitting reading per AM/PM block",
    description: "When a calendar day has duplicate sitting readings within AM (< 12:00) or PM (>= 12:00), keep the highest-systolic reading per AM/PM block while preserving non-sitting orthostatic readings and any reading with irregularPulse: true. Note: selecting the maximum systolic reading introduces upward systolic selection bias relative to standard SMBP averaging.",
    lossKind: "coarsening",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneRecord(model);
      const bestIndexByBlock = new Map<string, number>();

      for (let i = 0; i < next.readings.length; i++) {
        const r = next.readings[i]!;
        if (!isCollapsibleSittingReading(r, next)) continue;
        const key = amPmBlockKey(r.time);
        const prevIdx = bestIndexByBlock.get(key);
        if (prevIdx === undefined) {
          bestIndexByBlock.set(key, i);
          continue;
        }
        const prev = next.readings[prevIdx]!;
        if (
          r.systolicMmHg > prev.systolicMmHg ||
          (r.systolicMmHg === prev.systolicMmHg && r.diastolicMmHg >= prev.diastolicMmHg)
        ) {
          bestIndexByBlock.set(key, i);
        }
      }

      const winningIndices = new Set(bestIndexByBlock.values());
      const kept = next.readings.filter(
        (r, i) => !isCollapsibleSittingReading(r, next) || winningIndices.has(i),
      );
      const dropped = next.readings.length - kept.length;
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: "No duplicate sitting AM/PM readings present",
        };
      }
      next.readings = kept;
      return {
        model: next,
        changed: true,
        receipt: `Collapsed ${dropped} duplicate sitting reading(s) to highest-systolic per AM/PM block (${kept.length} kept; irregularPulse and orthostatic readings preserved)`,
      };
    },
  },
];
