// Sender-side budget steps for `oncology-mcode` (`Shc2OncologyMcodeCardContents`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  Shc2OncologyMcodeBundleEntry,
  Shc2OncologyMcodeCardContents,
  Shc2OncologyMcodeImmunotherapyFlag,
  Shc2OncologyMcodeMedicationStatement,
} from "./model.d.ts";

function cloneCard(model: Shc2OncologyMcodeCardContents): Shc2OncologyMcodeCardContents {
  return structuredClone(model);
}

function isCycleCountNote(text: string): boolean {
  return (
    /^Cycles:\s*\d+\/\d+$/.test(text) ||
    /^Cycles completed:\s*\d+$/.test(text) ||
    /^Cycles planned:\s*\d+$/.test(text)
  );
}

function isActiveOrPlanned(reg: Shc2OncologyMcodeMedicationStatement): boolean {
  return reg.status === "active" || reg.status === "on-hold" || reg.status === "intended";
}

function regimenRecencyKey(reg: Shc2OncologyMcodeMedicationStatement): string {
  return reg.effectivePeriod.end ?? reg.effectivePeriod.start;
}

function regimenLabel(reg: Shc2OncologyMcodeMedicationStatement): string {
  return (
    reg.medicationCodeableConcept.text ??
    reg.medicationCodeableConcept.coding?.[0]?.display ??
    reg.medicationCodeableConcept.coding?.[0]?.code ??
    ""
  );
}

function flagMatchesRegimen(
  flag: Shc2OncologyMcodeImmunotherapyFlag,
  reg: Shc2OncologyMcodeMedicationStatement,
): boolean {
  const txt = flag.code.text ?? "";
  const prefix = "IMMUNOTHERAPY ALERT (irAE risk): ";
  if (!txt.startsWith(prefix)) return false;
  const rest = txt.slice(prefix.length);
  const sep = rest.indexOf(" - ");
  if (sep < 0) return false;
  const flagRegName = rest.slice(0, sep);
  return (
    flagRegName === regimenLabel(reg) &&
    flag.period.start === reg.effectivePeriod.start &&
    (flag.period.end ?? "") === (reg.effectivePeriod.end ?? "")
  );
}

export const BUDGET_STEPS: readonly BudgetStep<Shc2OncologyMcodeCardContents>[] = [
  {
    id: "drop-optional-notes",
    label: "Drop optional regimen cycle counts",
    description:
      "Remove optional non-safety regimen cycle-count annotations (Cycles: X/Y) from MedicationStatement.note while preserving drug names, dates, statuses, immunotherapy Flags, and lifetime Cardiotoxic cumulative dose safety notes.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      let dropped = 0;
      for (const entry of next.bundle.entry) {
        if (entry.resource.resourceType !== "MedicationStatement") continue;
        const reg = entry.resource;
        if (!reg.note || reg.note.length === 0) continue;
        const kept = reg.note.filter((n) => !isCycleCountNote(n.text));
        if (kept.length !== reg.note.length) {
          dropped++;
          if (kept.length > 0) {
            reg.note = kept;
          } else {
            delete reg.note;
          }
        }
      }
      if (dropped === 0) {
        return {
          model: next,
          changed: false,
          receipt: "No optional non-safety regimen cycle counts present",
        };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped optional cycle-count notes on ${dropped} regimen(s) (cardiotoxic safety notes preserved)`,
      };
    },
  },
  {
    id: "keep-active-and-recent-regimens",
    label: "Keep active, intended, and most recent prior regimen",
    description:
      "When more than 3 systemic therapy MedicationStatement entries exist, retain all active, on-hold, and intended regimens plus the single most recent completed/stopped regimen (and any matching immunotherapy Flag entries).",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const medEntries: { entryIdx: number; reg: Shc2OncologyMcodeMedicationStatement }[] = [];
      for (let i = 0; i < next.bundle.entry.length; i++) {
        const res = next.bundle.entry[i]!.resource;
        if (res.resourceType === "MedicationStatement") {
          medEntries.push({ entryIdx: i, reg: res });
        }
      }
      if (medEntries.length <= 3) {
        return {
          model: next,
          changed: false,
          receipt: `Summary already has ${medEntries.length} regimen(s) (<= 3)`,
        };
      }

      const keepMedEntryIdxs = new Set<number>();
      let bestHistoricalEntryIdx: number | null = null;
      let bestHistoricalKey = "";
      let bestHistoricalStart = "";

      for (const item of medEntries) {
        const r = item.reg;
        if (isActiveOrPlanned(r)) {
          keepMedEntryIdxs.add(item.entryIdx);
          continue;
        }
        if (r.status === "completed" || r.status === "stopped") {
          const key = regimenRecencyKey(r);
          if (
            bestHistoricalEntryIdx === null ||
            key > bestHistoricalKey ||
            (key === bestHistoricalKey && r.effectivePeriod.start >= bestHistoricalStart)
          ) {
            bestHistoricalEntryIdx = item.entryIdx;
            bestHistoricalKey = key;
            bestHistoricalStart = r.effectivePeriod.start;
          }
        }
      }

      if (bestHistoricalEntryIdx !== null) {
        keepMedEntryIdxs.add(bestHistoricalEntryIdx);
      }

      const droppedRegimens = medEntries.filter((item) => !keepMedEntryIdxs.has(item.entryIdx));
      if (droppedRegimens.length === 0) {
        return {
          model: next,
          changed: false,
          receipt: `All ${medEntries.length} regimen(s) are already active/on-hold/intended or the sole recent prior regimen`,
        };
      }

      const keptRegs = medEntries
        .filter((item) => keepMedEntryIdxs.has(item.entryIdx))
        .map((item) => item.reg);

      const newEntries: Shc2OncologyMcodeBundleEntry[] = [];
      for (let i = 0; i < next.bundle.entry.length; i++) {
        const entry = next.bundle.entry[i]!;
        if (entry.resource.resourceType === "MedicationStatement") {
          if (keepMedEntryIdxs.has(i)) newEntries.push(entry);
        } else if (entry.resource.resourceType === "Flag") {
          const flag = entry.resource;
          if (keptRegs.some((reg) => flagMatchesRegimen(flag, reg))) {
            newEntries.push(entry);
          }
        } else {
          newEntries.push(entry);
        }
      }
      next.bundle.entry = newEntries;

      return {
        model: next,
        changed: true,
        receipt: `Retained ${keptRegs.length} active/on-hold/intended and most recent prior regimen(s) (dropped ${droppedRegimens.length} older regimen(s))`,
      };
    },
  },
];
