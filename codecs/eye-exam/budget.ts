// Sender-side budget steps for `eye-exam` (`Shc2EyeExamCardContents`: `{ bundle, shlink? }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  Shc2EyeExamBundleEntry,
  Shc2EyeExamCardContents,
  Shc2EyeExamObservation,
  Shc2EyeExamVisionPrescription,
} from "./types.ts";

function cloneCard(model: Shc2EyeExamCardContents): Shc2EyeExamCardContents {
  return structuredClone(model);
}

function isVisitObservation(entry: Shc2EyeExamBundleEntry): entry is Shc2EyeExamBundleEntry & {
  resource: Shc2EyeExamObservation & { effectiveDateTime: string };
} {
  const r = entry.resource;
  return (
    r.resourceType === "Observation" &&
    typeof r.effectiveDateTime === "string" &&
    r.bodySite !== undefined
  );
}

function isPdObservation(entry: Shc2EyeExamBundleEntry): entry is Shc2EyeExamBundleEntry & {
  resource: Shc2EyeExamObservation;
} {
  const r = entry.resource;
  if (r.resourceType !== "Observation") return false;
  return r.code.coding?.some((c) => c.code === "8639-7" || c.code === "79886-8") === true;
}

function isVisionPrescription(entry: Shc2EyeExamBundleEntry): entry is Shc2EyeExamBundleEntry & {
  resource: Shc2EyeExamVisionPrescription;
} {
  return entry.resource.resourceType === "VisionPrescription";
}

/**
 * Chronological comparator for FHIR R4 visit `effectiveDateTime` strings:
 * date `YYYY-MM-DD`, untimed before timed on the same calendar date, then `HH:MM`, then offset.
 */
function compareEffectiveChronologically(a: string, b: string): number {
  const aDate = a.slice(0, 10);
  const bDate = b.slice(0, 10);
  if (aDate !== bDate) return aDate < bDate ? -1 : 1;
  const aTimed = a.length > 10;
  const bTimed = b.length > 10;
  if (aTimed !== bTimed) return aTimed ? 1 : -1;
  if (!aTimed) return 0;
  const aHm = a.slice(11, 16);
  const bHm = b.slice(11, 16);
  if (aHm !== bHm) return aHm < bHm ? -1 : 1;
  const aTz = a.slice(19);
  const bTz = b.slice(19);
  if (aTz === bTz) return 0;
  return aTz < bTz ? -1 : 1;
}

/**
 * Drop any `Practitioner` or `BodyStructure` entries no longer referenced by any remaining
 * `Observation.performer`, `Observation.bodySite.extension`, or `VisionPrescription.prescriber`
 * so pruned Bundles still conform to the closed eye-exam profiles.
 */
function pruneUnreferencedPractitioners(
  entries: Shc2EyeExamBundleEntry[],
): Shc2EyeExamBundleEntry[] {
  const referenced = new Set<string>();
  for (const e of entries) {
    const r = e.resource;
    if (r.resourceType === "Observation") {
      if (Array.isArray(r.performer)) {
        for (const p of r.performer) {
          if (typeof p.reference === "string") referenced.add(p.reference);
        }
      }
      if (r.bodySite && Array.isArray(r.bodySite.extension)) {
        for (const ext of r.bodySite.extension) {
          if (typeof ext.valueReference?.reference === "string") {
            referenced.add(ext.valueReference.reference);
          }
        }
      }
    } else if (r.resourceType === "VisionPrescription" && "reference" in r.prescriber) {
      referenced.add(r.prescriber.reference);
    }
  }
  return entries.filter((e) => {
    const r = e.resource;
    if (r.resourceType !== "Practitioner" && r.resourceType !== "BodyStructure") return true;
    if (referenced.has(e.fullUrl)) return true;
    if (typeof r.id === "string" && referenced.has(`${r.resourceType}/${r.id}`)) return true;
    return false;
  });
}

/**
 * Map each `VisionPrescription` entry index to its paired Pupillary Distance `Observation` entry index (if any).
 */
function pairPdEntries(entries: Shc2EyeExamBundleEntry[]): Map<number, number> {
  const vpIndices: number[] = [];
  const pdIndices: number[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (isVisionPrescription(e)) vpIndices.push(i);
    else if (isPdObservation(e)) pdIndices.push(i);
  }
  const paired = new Map<number, number>(); // vpEntryIdx -> pdEntryIdx
  const usedPd = new Set<number>();

  // Pass 1: immediately following a VisionPrescription
  for (const pdIdx of pdIndices) {
    const prev = pdIdx - 1;
    if (prev >= 0 && isVisionPrescription(entries[prev]!) && !paired.has(prev)) {
      const vp = entries[prev]!.resource as Shc2EyeExamVisionPrescription;
      const pd = entries[pdIdx]!.resource as Shc2EyeExamObservation;
      if (pd.effectiveDateTime === vp.dateWritten) {
        paired.set(prev, pdIdx);
        usedPd.add(pdIdx);
      }
    }
  }
  // Pass 2: fallback matching by dateWritten
  for (const pdIdx of pdIndices) {
    if (usedPd.has(pdIdx)) continue;
    const pd = entries[pdIdx]!.resource as Shc2EyeExamObservation;
    for (const vpIdx of vpIndices) {
      if (paired.has(vpIdx)) continue;
      const vp = entries[vpIdx]!.resource as Shc2EyeExamVisionPrescription;
      if (pd.effectiveDateTime === vp.dateWritten) {
        paired.set(vpIdx, pdIdx);
        usedPd.add(pdIdx);
        break;
      }
    }
  }
  return paired;
}

export const BUDGET_STEPS: readonly BudgetStep<Shc2EyeExamCardContents>[] = [
  {
    id: "drop-visit-and-rx-notes",
    label: "Drop visit and prescription notes",
    description:
      "Remove optional clinical notes on exam visit Observations and dispensing notes on optical lens specifications.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      let visitNotes = 0;
      let rxNotes = 0;

      for (const e of next.bundle.entry) {
        if (isVisitObservation(e) && e.resource.note !== undefined) {
          delete e.resource.note;
          visitNotes++;
        } else if (isVisionPrescription(e)) {
          for (const spec of e.resource.lensSpecification) {
            if (spec.note !== undefined) {
              delete spec.note;
              rxNotes++;
            }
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
    description:
      "Retain the 3 most recent chronological eye exam visits while preserving all prescriptions and baseline parameters.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const distinctVisits = new Set<string>();
      for (const e of next.bundle.entry) {
        if (isVisitObservation(e)) {
          distinctVisits.add(e.resource.effectiveDateTime);
        }
      }
      if (distinctVisits.size <= 3) {
        return {
          model: next,
          changed: false,
          receipt: `Record already has ${distinctVisits.size} visit(s) (<= 3)`,
        };
      }
      const sorted = [...distinctVisits].sort(compareEffectiveChronologically);
      const kept = new Set(sorted.slice(-3));
      const dropped = sorted.length - kept.size;
      next.bundle.entry = pruneUnreferencedPractitioners(
        next.bundle.entry.filter((e) => !isVisitObservation(e) || kept.has(e.resource.effectiveDateTime)),
      );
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
    description:
      "Retain only the most recent chronological eye exam visit (when visits exist) and the most recent optical VisionPrescription (when multiple exist).",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const distinctVisits = new Set<string>();
      const vpEntryIndices: number[] = [];
      for (let i = 0; i < next.bundle.entry.length; i++) {
        const e = next.bundle.entry[i]!;
        if (isVisitObservation(e)) {
          distinctVisits.add(e.resource.effectiveDateTime);
        } else if (isVisionPrescription(e)) {
          vpEntryIndices.push(i);
        }
      }

      let droppedVisits = 0;
      let droppedRx = 0;
      let keptVisitKey: string | null = null;
      let keptVpIdx: number | null = null;

      if (distinctVisits.size > 1) {
        const sorted = [...distinctVisits].sort(compareEffectiveChronologically);
        keptVisitKey = sorted[sorted.length - 1]!;
        droppedVisits = sorted.length - 1;
      }

      const pdPairing = pairPdEntries(next.bundle.entry);
      const droppedPdIndices = new Set<number>();

      if (vpEntryIndices.length > 1) {
        let bestIdx = vpEntryIndices[0]!;
        let bestDate = (next.bundle.entry[bestIdx]!.resource as Shc2EyeExamVisionPrescription)
          .dateWritten;
        for (let k = 1; k < vpEntryIndices.length; k++) {
          const idx = vpEntryIndices[k]!;
          const d = (next.bundle.entry[idx]!.resource as Shc2EyeExamVisionPrescription).dateWritten;
          if (d >= bestDate) {
            bestDate = d;
            bestIdx = idx;
          }
        }
        keptVpIdx = bestIdx;
        droppedRx = vpEntryIndices.length - 1;
        for (const vpIdx of vpEntryIndices) {
          if (vpIdx !== keptVpIdx) {
            const pdIdx = pdPairing.get(vpIdx);
            if (pdIdx !== undefined) droppedPdIndices.add(pdIdx);
          }
        }
      }

      if (droppedVisits + droppedRx === 0) {
        return {
          model: next,
          changed: false,
          receipt: "Record already has at most 1 visit and 1 prescription",
        };
      }

      next.bundle.entry = pruneUnreferencedPractitioners(
        next.bundle.entry.filter((e, i) => {
          if (keptVisitKey !== null && isVisitObservation(e)) {
            return e.resource.effectiveDateTime === keptVisitKey;
          }
          if (keptVpIdx !== null && isVisionPrescription(e)) {
            return i === keptVpIdx;
          }
          if (droppedPdIndices.has(i)) {
            return false;
          }
          return true;
        }),
      );

      return {
        model: next,
        changed: true,
        receipt: `Retained latest visit and prescription (dropped ${droppedVisits} older visit(s) and ${droppedRx} older prescription(s))`,
      };
    },
  },
];
