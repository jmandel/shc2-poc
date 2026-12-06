// Sender-side budget steps for `genetic-pedigree` (`GeneticPedigree`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { GeneticPedigree, PedigreeMember } from "./model.d.ts";

function clonePedigree(model: GeneticPedigree): GeneticPedigree {
  return structuredClone(model);
}

function hasClinicalFindings(member: PedigreeMember): boolean {
  return (member.conditions?.length ?? 0) > 0 || (member.variants?.length ?? 0) > 0;
}

export const BUDGET_STEPS: readonly BudgetStep<GeneticPedigree>[] = [
  {
    id: "drop-member-notes",
    label: "Drop pedigree and condition notes",
    description: "Remove optional family ancestryNotes and optional condition subtype customLabel notes (preserving required customLabel when condition === 'other').",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = clonePedigree(model);
      let droppedAncestry = 0;
      let droppedConditionNotes = 0;

      if (next.ancestryNotes !== undefined) {
        delete next.ancestryNotes;
        droppedAncestry = 1;
      }
      for (const m of next.members) {
        for (const c of m.conditions ?? []) {
          if (
            c.customLabel !== undefined &&
            typeof c.condition === "string" &&
            c.condition !== "other"
          ) {
            delete c.customLabel;
            droppedConditionNotes++;
          }
        }
      }

      if (droppedAncestry + droppedConditionNotes === 0) {
        return { model: next, changed: false, receipt: "No optional pedigree or condition notes present" };
      }
      const parts: string[] = [];
      if (droppedAncestry > 0) parts.push("ancestryNotes");
      if (droppedConditionNotes > 0) parts.push(`${droppedConditionNotes} condition subtype note(s)`);
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${parts.join(" and ")}`,
      };
    },
  },
  {
    id: "drop-unaffected-leaf-relatives",
    label: "Drop unaffected leaf relatives",
    description: "Prune unaffected non-proband leaf relatives with no conditions, no genetic variants, and no children in the pedigree graph, safely re-indexing parent, twin, and consanguinity references.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = clonePedigree(model);
      const originalCount = next.members.length;
      if (originalCount <= 1) {
        return { model: next, changed: false, receipt: "No unaffected leaf relatives present" };
      }

      // Prune iteratively to a fixed point so the transformation is strictly idempotent:
      // once an unaffected leaf is removed, any unaffected ancestor who only existed as
      // that leaf's parent also becomes a leaf and is pruned in the same pass.
      const alive = new Set<number>(next.members.map((_, i) => i));
      let prunedAny = true;
      while (prunedAny) {
        prunedAny = false;
        const parentIndices = new Set<number>();
        for (const idx of alive) {
          const m = next.members[idx]!;
          if (m.motherIndex !== undefined && alive.has(m.motherIndex)) {
            parentIndices.add(m.motherIndex);
          }
          if (m.fatherIndex !== undefined && alive.has(m.fatherIndex)) {
            parentIndices.add(m.fatherIndex);
          }
        }

        const toRemove: number[] = [];
        for (const idx of alive) {
          if (idx === 0) continue; // Proband is always retained at index 0.
          if (parentIndices.has(idx)) continue;
          const m = next.members[idx]!;
          if (!hasClinicalFindings(m)) {
            toRemove.push(idx);
          }
        }
        if (toRemove.length > 0) {
          for (const idx of toRemove) alive.delete(idx);
          prunedAny = true;
        }
      }

      const keptOldIndices = [...alive].sort((a, b) => a - b);
      const dropped = originalCount - keptOldIndices.length;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No unaffected leaf relatives present" };
      }

      const oldToNew = new Map<number, number>();
      keptOldIndices.forEach((oldIdx, newIdx) => oldToNew.set(oldIdx, newIdx));

      // Count surviving members per twinGroup so orphaned singleton twin groups are cleaned up.
      const twinCounts = new Map<number, number>();
      for (const oldIdx of keptOldIndices) {
        const tg = next.members[oldIdx]!.twinGroup;
        if (tg !== undefined) {
          twinCounts.set(tg, (twinCounts.get(tg) ?? 0) + 1);
        }
      }
      const twinRemap = new Map<number, number>();
      let nextTwinId = 1;
      for (const oldIdx of keptOldIndices) {
        const tg = next.members[oldIdx]!.twinGroup;
        if (tg !== undefined && (twinCounts.get(tg) ?? 0) >= 2 && !twinRemap.has(tg)) {
          twinRemap.set(tg, nextTwinId++);
        }
      }

      const remappedMembers: PedigreeMember[] = keptOldIndices.map((oldIdx) => {
        const m = next.members[oldIdx]!;
        if (m.motherIndex !== undefined) {
          const mapped = oldToNew.get(m.motherIndex);
          if (mapped !== undefined) m.motherIndex = mapped;
          else delete m.motherIndex;
        }
        if (m.fatherIndex !== undefined) {
          const mapped = oldToNew.get(m.fatherIndex);
          if (mapped !== undefined) m.fatherIndex = mapped;
          else delete m.fatherIndex;
        }
        if (m.consanguineousPartnerIndex !== undefined) {
          const mapped = oldToNew.get(m.consanguineousPartnerIndex);
          if (mapped !== undefined) m.consanguineousPartnerIndex = mapped;
          else delete m.consanguineousPartnerIndex;
        }
        if (m.twinGroup !== undefined) {
          const mappedTwin = twinRemap.get(m.twinGroup);
          if (mappedTwin !== undefined) {
            m.twinGroup = mappedTwin;
          } else {
            delete m.twinGroup;
            delete m.monozygotic;
          }
        }
        return m;
      });

      next.members = remappedMembers;
      return {
        model: next,
        changed: true,
        receipt: `Removed ${dropped} unaffected leaf relative(s) (${remappedMembers.length} of ${originalCount} members retained)`,
      };
    },
  },
];
