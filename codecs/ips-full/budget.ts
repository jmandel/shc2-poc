// Sender-side budget steps for `ips-full` (`IpsFullModel`: `{ bundle?, shlink? }`).
// Pure, deterministic, and idempotent; never mutates input card contents.

import type { BudgetStep } from "../../src/budget.ts";
import type {
  CodeableConcept,
  CompositionSection,
  ConditionClinicalStatus,
  IpsFullModel,
  MedicationRequestStatus,
  MedicationStatementStatus,
  Shc2IpsBundle,
  Shc2IpsBundleEntry,
  Shc2IpsComposition,
  Shc2IpsCondition,
  Shc2IpsMedicationRequest,
  Shc2IpsMedicationStatement,
  Shc2IpsResource,
} from "./model.d.ts";

const LOINC_SYSTEM = "http://loinc.org";
const LIST_EMPTY_SYSTEM = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
const UUID_V5_RE =
  /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

function getBundle(model: IpsFullModel): Shc2IpsBundle | undefined {
  return "bundle" in model ? model.bundle : undefined;
}

function normalizeText(s: string): string {
  return s.trim().toLowerCase();
}

function clearDerivedUuidV5Identifier(bundle: Shc2IpsBundle): void {
  if (
    bundle.identifier &&
    bundle.identifier.system === "urn:ietf:rfc:3986" &&
    UUID_V5_RE.test(bundle.identifier.value)
  ) {
    delete bundle.identifier;
  }
}

function resolveEntryIndex(entries: Shc2IpsBundleEntry[], ref: string): number {
  for (let i = 0; i < entries.length; i++) {
    if (entries[i]!.fullUrl === ref) return i;
  }
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.includes(":")) {
    const rt = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    for (let i = 0; i < entries.length; i++) {
      const r = entries[i]!.resource;
      if (r.resourceType === rt && r.id === id) return i;
    }
  }
  return -1;
}

function findComposition(bundle: Shc2IpsBundle): Shc2IpsComposition | undefined {
  const first = bundle.entry[0]?.resource;
  if (first && first.resourceType === "Composition") return first;
  for (const e of bundle.entry) {
    if (e.resource.resourceType === "Composition") return e.resource;
  }
  return undefined;
}

function findSection(comp: Shc2IpsComposition, loincCode: string): CompositionSection | undefined {
  return comp.section.find((sec) =>
    sec.code.coding?.some((c) => (!c.system || c.system === LOINC_SYSTEM) && c.code === loincCode),
  );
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

function collectResourceConcepts(res: Shc2IpsResource): CodeableConcept[] {
  const out: CodeableConcept[] = [];
  switch (res.resourceType) {
    case "Condition":
      out.push(res.code);
      if (res.severity) out.push(res.severity);
      break;
    case "AllergyIntolerance":
      out.push(res.code);
      for (const rx of res.reaction ?? []) {
        for (const m of rx.manifestation ?? []) out.push(m);
      }
      break;
    case "MedicationStatement":
      if (res.medicationCodeableConcept) out.push(res.medicationCodeableConcept);
      for (const d of res.dosage ?? []) {
        if (d.route) out.push(d.route);
      }
      break;
    case "MedicationRequest":
      if (res.medicationCodeableConcept) out.push(res.medicationCodeableConcept);
      for (const d of res.dosageInstruction ?? []) {
        if (d.route) out.push(d.route);
      }
      break;
    case "Medication":
      out.push(res.code);
      if (res.form) out.push(res.form);
      break;
    case "Immunization":
      out.push(res.vaccineCode);
      break;
    case "Procedure":
      out.push(res.code);
      break;
    case "Observation":
      out.push(res.code);
      if (res.valueCodeableConcept) out.push(res.valueCodeableConcept);
      for (const interp of res.interpretation ?? []) out.push(interp);
      for (const comp of res.component ?? []) {
        out.push(comp.code);
        if (comp.valueCodeableConcept) out.push(comp.valueCodeableConcept);
        for (const interp of comp.interpretation ?? []) out.push(interp);
      }
      break;
    case "Device":
      out.push(res.type);
      break;
    case "Consent":
      for (const c of res.category ?? []) out.push(c);
      if (res.policyRule) out.push(res.policyRule);
      break;
    case "Flag":
      out.push(res.code);
      break;
    default:
      break;
  }
  return out;
}

function collectAllConcepts(bundle: Shc2IpsBundle): CodeableConcept[] {
  const concepts: CodeableConcept[] = [];
  for (const e of bundle.entry) {
    concepts.push(...collectResourceConcepts(e.resource));
  }
  return concepts;
}

function setEmptyMandatorySection(section: CompositionSection, kindPlural: string): void {
  delete section.entry;
  section.text = {
    status: "generated",
    div: `<div xmlns="http://www.w3.org/1999/xhtml">No known ${kindPlural}</div>`,
  };
  section.emptyReason = {
    coding: [{ system: LIST_EMPTY_SYSTEM, code: "nilknown", display: "Nil Known" }],
  };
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
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "Link-only IPS card has no redundant text or notes" };
      }

      let droppedTexts = 0;
      for (const cc of collectAllConcepts(bundle)) {
        if (stripDuplicateConceptText(cc)) {
          droppedTexts++;
        }
      }

      let droppedNotes = 0;
      for (const entry of bundle.entry) {
        if (entry.resource.resourceType !== "MedicationStatement") continue;
        const med = entry.resource as Shc2IpsMedicationStatement;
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
      clearDerivedUuidV5Identifier(bundle);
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
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No medication notes present" };
      }
      let dropped = 0;
      for (const entry of bundle.entry) {
        if (entry.resource.resourceType === "MedicationStatement" && entry.resource.note !== undefined) {
          delete entry.resource.note;
          dropped++;
        }
      }
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No medication notes present" };
      }
      clearDerivedUuidV5Identifier(bundle);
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
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }
      const comp = findComposition(bundle);
      const sec = comp ? findSection(comp, "11450-4") : undefined;
      if (!sec || !sec.entry || sec.entry.length === 0) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }

      const dropEntryIndices = new Set<number>();
      const keptRefs = [];
      for (const ref of sec.entry) {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        if (idx < 0 || bundle.entry[idx]!.resource.resourceType !== "Condition") {
          keptRefs.push(ref);
          continue;
        }
        const cond = bundle.entry[idx]!.resource as Shc2IpsCondition;
        const clin = cond.clinicalStatus?.coding?.[0]?.code;
        const ver = cond.verificationStatus?.coding?.[0]?.code as string | undefined;
        const keep =
          !(ver !== undefined && EXCLUDED_PROBLEM_VERIFICATION_STATUSES.has(ver)) &&
          (clin === undefined || ACTIVE_PROBLEM_STATUSES.has(clin));
        if (keep) {
          keptRefs.push(ref);
        } else {
          dropEntryIndices.add(idx);
        }
      }

      const dropped = dropEntryIndices.size;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No inactive or resolved problems present" };
      }

      if (keptRefs.length === 0) {
        setEmptyMandatorySection(sec, "problems");
      } else {
        sec.entry = keptRefs;
      }
      bundle.entry = bundle.entry.filter((_, i) => !dropEntryIndices.has(i));
      clearDerivedUuidV5Identifier(bundle);

      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} non-active problem(s) (${keptRefs.length} active/unspecified retained)`,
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
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }
      const comp = findComposition(bundle);
      const sec = comp ? findSection(comp, "10160-0") : undefined;
      if (!sec || !sec.entry || sec.entry.length === 0) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }

      const dropEntryIndices = new Set<number>();
      const keptRefs = [];
      const referencedMedIndices = new Set<number>();

      for (const ref of sec.entry) {
        const idx = resolveEntryIndex(bundle.entry, ref.reference);
        const res = idx >= 0 ? bundle.entry[idx]!.resource : undefined;
        if (
          !res ||
          (res.resourceType !== "MedicationStatement" && res.resourceType !== "MedicationRequest")
        ) {
          keptRefs.push(ref);
          continue;
        }
        const med = res as Shc2IpsMedicationStatement | Shc2IpsMedicationRequest;
        const keep = med.status === undefined || ACTIVE_MEDICATION_STATUSES.has(med.status);
        if (keep) {
          keptRefs.push(ref);
          if (med.medicationReference?.reference) {
            const medIdx = resolveEntryIndex(bundle.entry, med.medicationReference.reference);
            if (medIdx >= 0) referencedMedIndices.add(medIdx);
          }
        } else {
          dropEntryIndices.add(idx);
        }
      }

      const dropped = dropEntryIndices.size;
      if (dropped === 0) {
        return { model: next, changed: false, receipt: "No inactive or completed medications present" };
      }

      // Drop unreferenced Medication resources orphaned by pruned statements/requests
      for (let i = 0; i < bundle.entry.length; i++) {
        if (bundle.entry[i]!.resource.resourceType === "Medication" && !referencedMedIndices.has(i)) {
          dropEntryIndices.add(i);
        }
      }

      if (keptRefs.length === 0) {
        setEmptyMandatorySection(sec, "medications");
      } else {
        sec.entry = keptRefs;
      }
      bundle.entry = bundle.entry.filter((_, i) => !dropEntryIndices.has(i));
      clearDerivedUuidV5Identifier(bundle);

      return {
        model: next,
        changed: true,
        receipt: `Dropped ${dropped} non-active medication(s) (${keptRefs.length} active/intended/on-hold retained)`,
      };
    },
  },
];
