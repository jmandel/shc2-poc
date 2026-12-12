// Sender-side budget steps for `bp-smbp` (`Shc2BpSmbpCardContents`: `{ bundle, shlink? }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  Shc2BpSmbpBundleEntry,
  Shc2BpSmbpCardContents,
  Shc2BpSmbpReading,
} from "./types.ts";

const MS_PER_DAY = 86_400_000;
const LOINC = "http://loinc.org";
const SNOMED = "http://snomed.info/sct";
const BP_SMBP_CS = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";
const CODEC_PROV_CS = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

function cloneCard(model: Shc2BpSmbpCardContents): Shc2BpSmbpCardContents {
  return structuredClone(model);
}

function hasCoding(
  cc: { coding?: Array<{ system?: string; code?: string }> } | undefined,
  system: string,
  code: string,
): boolean {
  return cc?.coding?.some((c) => (!c.system || c.system === system) && c.code === code) === true;
}

function isDerivedSummaryEntry(entry: Shc2BpSmbpBundleEntry): boolean {
  const res = entry.resource;
  if (res.resourceType !== "Observation") return false;
  const tags = (res.meta as { tag?: Array<{ system?: string; code?: string }> } | undefined)?.tag;
  if (tags?.some((t) => t.system === CODEC_PROV_CS && t.code === "codec-derived")) {
    return true;
  }
  return (
    hasCoding(res.code, LOINC, "96607-7") ||
    hasCoding(res.code, BP_SMBP_CS, "acc-aha-2017-bp-category")
  );
}

function isCategoryEntry(entry: Shc2BpSmbpBundleEntry): boolean {
  const res = entry.resource;
  return res.resourceType === "Observation" && hasCoding(res.code, BP_SMBP_CS, "acc-aha-2017-bp-category");
}

function isBpReadingEntry(entry: Shc2BpSmbpBundleEntry): entry is Shc2BpSmbpBundleEntry & { resource: Shc2BpSmbpReading } {
  const res = entry.resource;
  return res.resourceType === "Observation" && hasCoding(res.code, LOINC, "85354-9");
}

function isStandaloneHrEntry(entry: Shc2BpSmbpBundleEntry): boolean {
  const res = entry.resource;
  return res.resourceType === "Observation" && hasCoding(res.code, LOINC, "8867-4");
}

function getBpValue(reading: Shc2BpSmbpReading, loincCode: string): number {
  for (const c of reading.component) {
    if ("valueQuantity" in c && hasCoding(c.code, LOINC, loincCode)) {
      return c.valueQuantity.value;
    }
  }
  return 0;
}

function isSittingOrDefault(reading: Shc2BpSmbpReading): boolean {
  for (const c of reading.component) {
    if ("valueCodeableConcept" in c && hasCoding(c.code, LOINC, "8361-8")) {
      const vc = c.valueCodeableConcept;
      return !vc.text && vc.coding?.length === 1 && hasCoding(vc, SNOMED, "33586001");
    }
  }
  return true;
}

function hasIrregularPulse(reading: Shc2BpSmbpReading): boolean {
  for (const c of reading.component) {
    if ("valueBoolean" in c && hasCoding(c.code, BP_SMBP_CS, "irregular-pulse") && c.valueBoolean === true) {
      return true;
    }
  }
  return false;
}

function isCollapsibleSittingReading(reading: Shc2BpSmbpReading): boolean {
  return isSittingOrDefault(reading) && !hasIrregularPulse(reading);
}

function amPmBlockKey(time: string): string {
  const day = time.slice(0, 10);
  const hour = Number(time.slice(11, 13));
  return `${day}|${hour < 12 ? "AM" : "PM"}`;
}

function minuteKey(time: string): number {
  return Math.floor(Date.parse(time) / 60_000);
}

function referenceTargets(entries: readonly Shc2BpSmbpBundleEntry[]): Set<string> {
  const targets = new Set<string>();
  for (const e of entries) {
    targets.add(e.fullUrl);
    if (e.resource.id) targets.add(`${e.resource.resourceType}/${e.resource.id}`);
  }
  return targets;
}

interface KeptReadingsResult {
  entries: Shc2BpSmbpBundleEntry[];
  /** Supplied average and category Observations still in the card. */
  summariesKept: number;
  /** `derivedFrom` references removed because they pointed at a dropped entry. */
  refsRemoved: number;
  /** Ids of summaries removed because the reference the profile requires would dangle. */
  summariesRemoved: string[];
}

/**
 * Keeps only the BP readings in `keptReadingEntryIndices` (and standalone heart-rate Observations at a
 * kept reading's minute). The sender's average and category Observations stay: they describe the whole
 * logged period through their effectivePeriod and measurement count. A `derivedFrom` reference that would
 * point at a dropped entry is removed; a category whose required `derivedFrom` would dangle is removed.
 */
function applyKeptReadings(
  entries: Shc2BpSmbpBundleEntry[],
  keptReadingEntryIndices: ReadonlySet<number>,
): KeptReadingsResult {
  const keptMinutes = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (keptReadingEntryIndices.has(i) && isBpReadingEntry(e)) {
      keptMinutes.add(minuteKey(e.resource.effectiveDateTime));
    }
  }

  let kept = entries.filter((e, i) => {
    if (isDerivedSummaryEntry(e)) return true;
    if (isBpReadingEntry(e)) return keptReadingEntryIndices.has(i);
    if (isStandaloneHrEntry(e)) {
      const hrEff = (e.resource as { effectiveDateTime?: string }).effectiveDateTime;
      return typeof hrEff === "string" && keptMinutes.has(minuteKey(hrEff));
    }
    return true;
  });

  let refsRemoved = 0;
  const summariesRemoved: string[] = [];
  for (let changed = true; changed; ) {
    changed = false;
    const targets = referenceTargets(kept);
    const next: Shc2BpSmbpBundleEntry[] = [];
    for (const e of kept) {
      const res = e.resource as { resourceType: string; derivedFrom?: Array<{ reference: string }> };
      if (res.resourceType === "Observation" && Array.isArray(res.derivedFrom)) {
        const live = res.derivedFrom.filter((r) => targets.has(r.reference));
        if (live.length !== res.derivedFrom.length) {
          changed = true;
          if (live.length === 0 && isCategoryEntry(e)) {
            summariesRemoved.push(e.resource.id ?? e.fullUrl);
            continue;
          }
          refsRemoved += res.derivedFrom.length - live.length;
          if (live.length > 0) res.derivedFrom = live;
          else delete res.derivedFrom;
        }
      }
      next.push(e);
    }
    kept = next;
  }

  return {
    entries: kept,
    summariesKept: kept.filter(isDerivedSummaryEntry).length,
    refsRemoved,
    summariesRemoved,
  };
}

/** Receipt text for what `applyKeptReadings` did to the supplied summaries. */
function summaryReceipt(r: KeptReadingsResult): string {
  const parts: string[] = [];
  if (r.summariesKept > 0) {
    parts.push(
      `kept ${r.summariesKept} supplied average/category Observation(s) unchanged; they still describe the full logged period`,
    );
  }
  if (r.refsRemoved > 0) {
    parts.push(`removed ${r.refsRemoved} derivedFrom reference(s) to dropped readings`);
  }
  if (r.summariesRemoved.length > 0) {
    parts.push(
      `removed category Observation(s) ${r.summariesRemoved.join(", ")} whose required derivedFrom target was dropped`,
    );
  }
  return parts.length > 0 ? `; ${parts.join("; ")}` : "";
}

function retainLastDays(
  model: Shc2BpSmbpCardContents,
  days: number,
): { model: Shc2BpSmbpCardContents; changed: boolean; receipt: string } {
  const next = cloneCard(model);
  const readings: Array<{ entryIndex: number; ms: number }> = [];
  for (let i = 0; i < next.bundle.entry.length; i++) {
    const e = next.bundle.entry[i]!;
    if (isBpReadingEntry(e)) {
      readings.push({ entryIndex: i, ms: Date.parse(e.resource.effectiveDateTime) });
    }
  }
  if (readings.length <= 1) {
    return { model: next, changed: false, receipt: `Log already spans <= ${days} days` };
  }

  let firstMs = readings[0]!.ms;
  let lastMs = readings[0]!.ms;
  for (const r of readings) {
    if (r.ms < firstMs) firstMs = r.ms;
    if (r.ms > lastMs) lastMs = r.ms;
  }

  const windowMs = days * MS_PER_DAY;
  if (lastMs - firstMs <= windowMs) {
    return { model: next, changed: false, receipt: `Log already spans <= ${days} days` };
  }

  const cutoffMs = lastMs - windowMs;
  const keptIndices = new Set<number>();
  for (const r of readings) {
    if (r.ms >= cutoffMs) keptIndices.add(r.entryIndex);
  }
  if (keptIndices.size === readings.length || keptIndices.size === 0) {
    return { model: next, changed: false, receipt: `Log already spans <= ${days} days` };
  }

  const dropped = readings.length - keptIndices.size;
  const applied = applyKeptReadings(next.bundle.entry, keptIndices);
  next.bundle.entry = applied.entries;
  return {
    model: next,
    changed: true,
    receipt: `Kept readings from the last ${days} days (${keptIndices.size} of ${readings.length}; dropped ${dropped})${summaryReceipt(applied)}`,
  };
}

export const BUDGET_STEPS: readonly BudgetStep<Shc2BpSmbpCardContents>[] = [
  {
    id: "drop-reading-notes",
    label: "Drop reading notes",
    description:
      "Remove the free-text note from each blood pressure reading. Notes on average Observations are kept.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      let dropped = 0;
      for (const e of next.bundle.entry) {
        if (isBpReadingEntry(e) && e.resource.note !== undefined) {
          delete e.resource.note;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No reading notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Removed the note from ${dropped} reading(s)`,
      };
    },
  },
  {
    id: "keep-last-30d",
    label: "Keep last 30 days",
    description:
      "Keep only readings within 30 days of the newest reading, and the standalone heart-rate Observations taken with them. Supplied average and category Observations are kept unchanged: they still describe the full logged period.",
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
    description:
      "Keep only readings within 14 days of the newest reading, and the standalone heart-rate Observations taken with them. Supplied average and category Observations are kept unchanged: they still describe the full logged period.",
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
    description:
      "For each calendar day and half-day (before or after 12:00), keep only the highest-systolic sitting reading (a reading with no posture counts as sitting). Non-sitting readings and readings flagged with irregular pulse are always kept. Supplied average and category Observations are kept unchanged. Note: keeping the maximum systolic reading biases the remaining readings upward relative to standard SMBP averaging.",
    lossKind: "coarsening",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const readingEntries: Array<{ entryIndex: number; reading: Shc2BpSmbpReading }> = [];
      for (let i = 0; i < next.bundle.entry.length; i++) {
        const e = next.bundle.entry[i]!;
        if (isBpReadingEntry(e)) {
          readingEntries.push({ entryIndex: i, reading: e.resource });
        }
      }

      const bestEntryIdxByBlock = new Map<string, { entryIndex: number; sys: number; dia: number }>();

      for (const { entryIndex, reading } of readingEntries) {
        if (!isCollapsibleSittingReading(reading)) continue;
        const key = amPmBlockKey(reading.effectiveDateTime);
        const sys = getBpValue(reading, "8480-6");
        const dia = getBpValue(reading, "8462-4");
        const prev = bestEntryIdxByBlock.get(key);
        if (!prev || sys > prev.sys || (sys === prev.sys && dia >= prev.dia)) {
          bestEntryIdxByBlock.set(key, { entryIndex, sys, dia });
        }
      }

      const winningEntryIndices = new Set<number>();
      for (const v of bestEntryIdxByBlock.values()) winningEntryIndices.add(v.entryIndex);

      const keptEntryIndices = new Set<number>();
      for (const { entryIndex, reading } of readingEntries) {
        if (!isCollapsibleSittingReading(reading) || winningEntryIndices.has(entryIndex)) {
          keptEntryIndices.add(entryIndex);
        }
      }

      const dropped = readingEntries.length - keptEntryIndices.size;
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: "No duplicate sitting AM/PM readings present",
        };
      }

      const applied = applyKeptReadings(next.bundle.entry, keptEntryIndices);
      next.bundle.entry = applied.entries;
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} sitting reading(s), keeping the highest-systolic sitting reading per AM/PM block (${keptEntryIndices.size} readings kept; irregular-pulse and non-sitting readings kept)${summaryReceipt(applied)}`,
      };
    },
  },
];
