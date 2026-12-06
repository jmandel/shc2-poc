// Sender-side budget steps for `genetic-pedigree` (`Shc2GeneticPedigreeCardContents`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  Shc2GeneticPedigreeBundle,
  Shc2GeneticPedigreeBundleEntry,
  Shc2GeneticPedigreeCardContents,
  Shc2GeneticPedigreeFamilyMemberHistory,
  Shc2GeneticPedigreeFmhExtension,
  Shc2GeneticPedigreeGroup,
  Shc2GeneticPedigreePatient,
  Shc2GeneticPedigreePatientExtension,
} from "./model.d.ts";

export type {
  Shc2GeneticPedigreeBundle,
  Shc2GeneticPedigreeBundleEntry,
  Shc2GeneticPedigreeCardContents,
  Shc2GeneticPedigreeFamilyMemberHistory,
};

const EXT_BASE = "https://lab.smarthealth.cards/StructureDefinition/";
const EXT_ANCESTRY = `${EXT_BASE}pedigree-ancestry-notes`;
const EXT_MEMBER_IDX = `${EXT_BASE}pedigree-member-index`;
const EXT_MOTHER_IDX = `${EXT_BASE}pedigree-mother-index`;
const EXT_FATHER_IDX = `${EXT_BASE}pedigree-father-index`;
const EXT_TWIN_GROUP = `${EXT_BASE}pedigree-twin-group`;
const EXT_MONOZYGOTIC = `${EXT_BASE}pedigree-monozygotic`;
const EXT_CONSANG_IDX = `${EXT_BASE}pedigree-consanguineous-partner-index`;
const EXT_VARIANT = `${EXT_BASE}pedigree-genetic-variant`;

function cloneCard(model: Shc2GeneticPedigreeCardContents): Shc2GeneticPedigreeCardContents {
  return structuredClone(model);
}

function getExtInt(exts: { url: string; valueInteger?: number }[] | undefined, url: string): number | undefined {
  const found = exts?.find((e) => e.url === url);
  return typeof found?.valueInteger === "number" ? found.valueInteger : undefined;
}

function fmhHasClinicalFindings(fmh: Shc2GeneticPedigreeFamilyMemberHistory): boolean {
  if ((fmh.condition?.length ?? 0) > 0) return true;
  return fmh.extension.some((e) => e.url === EXT_VARIANT);
}

function remapMemberExtensions<T extends Shc2GeneticPedigreePatientExtension | Shc2GeneticPedigreeFmhExtension>(
  exts: T[],
  newIdx: number,
  oldToNew: Map<number, number>,
  twinRemap: Map<number, number>,
): T[] {
  const out: T[] = [];
  for (const ext of exts) {
    if (ext.url === EXT_MEMBER_IDX) {
      out.push({ ...ext, valueInteger: newIdx });
    } else if (ext.url === EXT_MOTHER_IDX) {
      const mapped = oldToNew.get((ext as { valueInteger: number }).valueInteger);
      if (mapped !== undefined) out.push({ ...ext, valueInteger: mapped });
    } else if (ext.url === EXT_FATHER_IDX) {
      const mapped = oldToNew.get((ext as { valueInteger: number }).valueInteger);
      if (mapped !== undefined) out.push({ ...ext, valueInteger: mapped });
    } else if (ext.url === EXT_CONSANG_IDX) {
      const mapped = oldToNew.get((ext as { valueInteger: number }).valueInteger);
      if (mapped !== undefined) out.push({ ...ext, valueInteger: mapped });
    } else if (ext.url === EXT_TWIN_GROUP) {
      const mappedTwin = twinRemap.get((ext as { valueInteger: number }).valueInteger);
      if (mappedTwin !== undefined) out.push({ ...ext, valueInteger: mappedTwin });
    } else if (ext.url === EXT_MONOZYGOTIC) {
      const oldTwin = getExtInt(exts as { url: string; valueInteger?: number }[], EXT_TWIN_GROUP);
      if (oldTwin !== undefined && twinRemap.has(oldTwin)) {
        out.push(ext);
      }
    } else {
      out.push(ext);
    }
  }
  return out;
}

export const BUDGET_STEPS: readonly BudgetStep<Shc2GeneticPedigreeCardContents>[] = [
  {
    id: "drop-member-notes",
    label: "Drop family ancestry notes",
    description:
      "Remove optional pedigree-ancestry-notes extension from the pedigree Group while preserving all member conditions, clinical subtype code.text labels (e.g., 'Triple-negative breast cancer'), and genetic variants.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const groupEntry = next.bundle.entry.find((e) => e.resource.resourceType === "Group");
      if (!groupEntry || groupEntry.resource.resourceType !== "Group") {
        return { model: next, changed: false, receipt: "No optional pedigree ancestry notes present" };
      }
      const grp: Shc2GeneticPedigreeGroup = groupEntry.resource;
      const before = grp.extension.length;
      grp.extension = grp.extension.filter((e) => e.url !== EXT_ANCESTRY);
      if (grp.extension.length === before) {
        return { model: next, changed: false, receipt: "No optional pedigree ancestry notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: "Dropped pedigree-ancestry-notes (condition clinical subtype labels preserved)",
      };
    },
  },
  {
    id: "drop-unaffected-leaf-relatives",
    label: "Drop unaffected leaf relatives",
    description:
      "Prune unaffected non-proband FamilyMemberHistory leaf relatives with no conditions, no genetic variants, and no children in the pedigree graph, safely re-indexing parent, twin, and consanguinity extensions and Group.quantity. Clinical caution: omitting unaffected relatives can distort Mendelian/Bayesian carrier-risk models (e.g., Tyrer-Cuzick, BOADICEA, BRCAPRO) that depend on unaffected family counts and ages.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneCard(model);
      const patientEntry = next.bundle.entry.find((e) => e.resource.resourceType === "Patient");
      const groupEntry = next.bundle.entry.find((e) => e.resource.resourceType === "Group");
      if (
        !patientEntry ||
        patientEntry.resource.resourceType !== "Patient" ||
        !groupEntry ||
        groupEntry.resource.resourceType !== "Group"
      ) {
        return { model: next, changed: false, receipt: "No unaffected leaf relatives present" };
      }

      const patient: Shc2GeneticPedigreePatient = patientEntry.resource;
      const group: Shc2GeneticPedigreeGroup = groupEntry.resource;

      const fmhByIdx = new Map<number, { entry: Shc2GeneticPedigreeBundleEntry; res: Shc2GeneticPedigreeFamilyMemberHistory }>();
      for (const entry of next.bundle.entry) {
        if (entry.resource.resourceType === "FamilyMemberHistory") {
          const idx = getExtInt(entry.resource.extension, EXT_MEMBER_IDX);
          if (idx !== undefined && idx >= 1) {
            fmhByIdx.set(idx, { entry, res: entry.resource });
          }
        }
      }

      const originalCount = 1 + fmhByIdx.size;
      if (originalCount <= 1) {
        return { model: next, changed: false, receipt: "No unaffected leaf relatives present" };
      }

      const extsFor = (idx: number) =>
        idx === 0 ? patient.extension : fmhByIdx.get(idx)?.res.extension;

      // Prune iteratively to a fixed point so the transformation is strictly idempotent:
      // once an unaffected leaf is removed, any unaffected ancestor who only existed as
      // that leaf's parent also becomes a leaf and is pruned in the same pass.
      const alive = new Set<number>([0, ...fmhByIdx.keys()]);
      let prunedAny = true;
      while (prunedAny) {
        prunedAny = false;
        const parentIndices = new Set<number>();
        for (const idx of alive) {
          const exts = extsFor(idx);
          const mi = getExtInt(exts, EXT_MOTHER_IDX);
          const fi = getExtInt(exts, EXT_FATHER_IDX);
          if (mi !== undefined && alive.has(mi)) parentIndices.add(mi);
          if (fi !== undefined && alive.has(fi)) parentIndices.add(fi);
        }

        const toRemove: number[] = [];
        for (const idx of alive) {
          if (idx === 0) continue; // Proband is always retained at index 0.
          if (parentIndices.has(idx)) continue;
          const fmh = fmhByIdx.get(idx);
          if (fmh && !fmhHasClinicalFindings(fmh.res)) {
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
        const tg = getExtInt(extsFor(oldIdx), EXT_TWIN_GROUP);
        if (tg !== undefined) {
          twinCounts.set(tg, (twinCounts.get(tg) ?? 0) + 1);
        }
      }
      const twinRemap = new Map<number, number>();
      let nextTwinId = 1;
      for (const oldIdx of keptOldIndices) {
        const tg = getExtInt(extsFor(oldIdx), EXT_TWIN_GROUP);
        if (tg !== undefined && (twinCounts.get(tg) ?? 0) >= 2 && !twinRemap.has(tg)) {
          twinRemap.set(tg, nextTwinId++);
        }
      }

      // Remap proband Patient extensions
      patient.extension = remapMemberExtensions(patient.extension, 0, oldToNew, twinRemap);

      // Remap surviving FamilyMemberHistory entries & drop pruned ones
      const keptEntries: Shc2GeneticPedigreeBundleEntry[] = [];
      for (const entry of next.bundle.entry) {
        if (entry.resource.resourceType === "FamilyMemberHistory") {
          const oldIdx = getExtInt(entry.resource.extension, EXT_MEMBER_IDX);
          if (oldIdx === undefined || !alive.has(oldIdx)) continue;
          const newIdx = oldToNew.get(oldIdx)!;
          entry.resource.extension = remapMemberExtensions(
            entry.resource.extension,
            newIdx,
            oldToNew,
            twinRemap,
          );
          if (entry.resource.id && entry.resource.id.startsWith("member-")) {
            entry.resource.id = `member-${newIdx}`;
          }
          keptEntries.push(entry);
        } else {
          keptEntries.push(entry);
        }
      }

      group.quantity = keptOldIndices.length;
      next.bundle.entry = keptEntries;

      return {
        model: next,
        changed: true,
        receipt: `Removed ${dropped} unaffected leaf relative(s) (${keptOldIndices.length} of ${originalCount} members retained)`,
      };
    },
  },
];
