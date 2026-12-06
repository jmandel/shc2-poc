// Sender-side budget steps for `ips-full` (`IpsFullModel`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  CodeableConcept,
  ConditionClinicalStatus,
  IpsClinicalModel,
  IpsFullModel,
  MedicationEntry,
  MedicationRequestStatus,
  MedicationStatementEntry,
  MedicationStatementStatus,
  ObservationBase,
  ObservationComponent,
} from "./model.d.ts";

const ACTIVE_PROBLEM_STATUSES: ReadonlySet<ConditionClinicalStatus> = new Set([
  "active",
  "recurrence",
  "relapse",
]);

const EXCLUDED_PROBLEM_VERIFICATION_STATUSES: ReadonlySet<string> = new Set([
  "entered-in-error",
  "refuted",
]);

const ACTIVE_MEDICATION_STATUSES: ReadonlySet<MedicationStatementStatus | MedicationRequestStatus> = new Set([
  "active",
  "intended",
  "on-hold",
]);

function cloneModel(model: IpsFullModel): IpsFullModel {
  return structuredClone(model);
}

function isClinicalModel(model: IpsFullModel): model is IpsClinicalModel & { shlink?: IpsFullModel["shlink"] } {
  return "patient" in model;
}

function isMedicationStatement(med: MedicationEntry): med is MedicationStatementEntry {
  return med.resourceType !== "MedicationRequest";
}

function normalizeText(s: string): string {
  return s.trim().toLowerCase();
}

function stripDuplicateConceptText(cc: CodeableConcept | undefined): boolean {
  if (!cc || typeof cc.text !== "string" || !Array.isArray(cc.coding) || cc.coding.length === 0) {
    return false;
  }
  const normText = normalizeText(cc.text);
  const duplicatesDisplay = cc.coding.some(
    (c) => typeof c.display === "string" && normalizeText(c.display) === normText,
  );
  if (!duplicatesDisplay) return false;
  delete cc.text;
  return true;
}

function collectObservationConcepts(
  entries: (ObservationBase & { component?: ObservationComponent[] })[] | undefined,
): CodeableConcept[] {
  if (!entries) return [];
  const out: CodeableConcept[] = [];
  for (const obs of entries) {
    out.push(obs.code);
    if (obs.valueCodeableConcept) out.push(obs.valueCodeableConcept);
    for (const interp of obs.interpretation ?? []) out.push(interp);
    for (const comp of obs.component ?? []) {
      out.push(comp.code);
      if (comp.valueCodeableConcept) out.push(comp.valueCodeableConcept);
      for (const interp of comp.interpretation ?? []) out.push(interp);
    }
  }
  return out;
}

function collectAllConcepts(model: IpsClinicalModel): CodeableConcept[] {
  const concepts: CodeableConcept[] = [];
  for (const p of model.problems ?? []) {
    concepts.push(p.code);
    if (p.severity) concepts.push(p.severity);
  }
  for (const a of model.allergies ?? []) {
    concepts.push(a.code);
    for (const rx of a.reaction ?? []) {
      for (const m of rx.manifestation ?? []) concepts.push(m);
    }
  }
  for (const m of model.medications ?? []) {
    if (m.medicationCodeableConcept) concepts.push(m.medicationCodeableConcept);
    if (m.medication) {
      concepts.push(m.medication.code);
      if (m.medication.form) concepts.push(m.medication.form);
    }
    const dosages = isMedicationStatement(m) ? m.dosage : m.dosageInstruction;
    for (const d of dosages ?? []) {
      if (d.route) concepts.push(d.route);
    }
  }
  for (const im of model.immunizations ?? []) {
    concepts.push(im.vaccineCode);
  }
  for (const pr of model.procedures ?? []) {
    concepts.push(pr.code);
  }
  concepts.push(...collectObservationConcepts(model.results));
  concepts.push(...collectObservationConcepts(model.vitalSigns));
  concepts.push(...collectObservationConcepts(model.socialHistory));
  concepts.push(...collectObservationConcepts(model.pregnancy));
  for (const d of model.devices ?? []) {
    concepts.push(d.device.type);
  }
  for (const ad of model.advanceDirectives ?? []) {
    for (const c of ad.category ?? []) concepts.push(c);
    if (ad.policyRule) concepts.push(ad.policyRule);
  }
  for (const al of model.alerts ?? []) {
    concepts.push(al.code);
  }
  return concepts;
}

export const BUDGET_STEPS: readonly BudgetStep<IpsFullModel>[] = [
  {
    id: "drop-redundant-notes-and-custom-displays",
    label: "Drop redundant duplicate text/notes",
    description:
      "Remove CodeableConcept.text that duplicates a coding display case-insensitively and medication notes that duplicate dosage instructions, preserving all unique human-visible wording.",
    lossKind: "lossless-semantic",
    clinicalRisk: "none",
    setsSubsetted: false,
    apply(model) {
      const next = cloneModel(model);
      if (!isClinicalModel(next)) {
        return { model: next, changed: false, receipt: "Link-only IPS card has no redundant text or notes" };
      }

      let droppedTexts = 0;
      for (const cc of collectAllConcepts(next)) {
        if (stripDuplicateConceptText(cc)) {
          droppedTexts++;
        }
      }

      let droppedNotes = 0;
      for (const med of next.medications ?? []) {
        if (!isMedicationStatement(med)) continue;
        const noteText = med.note?.[0]?.text;
        const dosageText = med.dosage?.[0]?.text;
        if (
          typeof noteText === "string" &&
          typeof dosageText === "string" &&
          normalizeText(noteText) === normalizeText(dosageText)
        ) {
          delete med.note;
          droppedNotes++;
        }
      }

      const total = droppedTexts + droppedNotes;
      if (total === 0) {
        return {
          model: next,
          changed: false,
          receipt: "No redundant duplicate concept text or duplicate medication notes present",
        };
      }
      return {
        model: next,
        changed: true,
        receipt: `Removed ${droppedTexts} duplicate concept text field(s) and ${droppedNotes} duplicate medication note(s)`,
      };
    },
  },
  {
    id: "drop-medication-notes",
    label: "Drop medication notes",
    description:
      "Remove optional free-text MedicationStatement.note entries while keeping medication codes, doses, routes, and dosing instructions.",
    lossKind: "omission-only",
    clinicalRisk: "low",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      if (!isClinicalModel(next) || !next.medications) {
        return { model: next, changed: false, receipt: "No medication notes present" };
      }
      let dropped = 0;
      for (const med of next.medications) {
        if (isMedicationStatement(med) && med.note !== undefined) {
          delete med.note;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No medication notes present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} medication note(s)`,
      };
    },
  },
  {
    id: "keep-active-problems-only",
    label: "Keep active problems only",
    description:
      "Retain problems with clinicalStatus omitted, active, recurrence, or relapse (excluding verificationStatus refuted or entered-in-error); omit resolved, inactive, remission, and refuted conditions.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      if (!isClinicalModel(next) || !next.problems || next.problems.length === 0) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }
      const before = next.problems.length;
      const kept = next.problems.filter(
        (p) =>
          !(p.verificationStatus !== undefined && EXCLUDED_PROBLEM_VERIFICATION_STATUSES.has(p.verificationStatus)) &&
          (p.clinicalStatus === undefined || ACTIVE_PROBLEM_STATUSES.has(p.clinicalStatus)),
      );
      const dropped = before - kept.length;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }
      if (kept.length === 0) {
        delete next.problems;
      } else {
        next.problems = kept;
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} non-active problem(s) (${kept.length} active/unspecified retained)`,
      };
    },
  },
  {
    id: "keep-active-medications-only",
    label: "Keep active medications only",
    description:
      "Retain medications with status omitted, active, intended, or on-hold; omit completed, stopped, not-taken, and unknown entries.",
    lossKind: "omission-only",
    clinicalRisk: "moderate",
    setsSubsetted: true,
    apply(model) {
      const next = cloneModel(model);
      if (!isClinicalModel(next) || !next.medications || next.medications.length === 0) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }
      const before = next.medications.length;
      const kept = next.medications.filter(
        (m) => m.status === undefined || ACTIVE_MEDICATION_STATUSES.has(m.status),
      );
      const dropped = before - kept.length;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }
      if (kept.length === 0) {
        delete next.medications;
      } else {
        next.medications = kept;
      }
      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} non-active medication(s) (${kept.length} active/intended/on-hold retained)`,
      };
    },
  },
];
