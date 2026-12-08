/**
 * web/core/viewer/fhir-inspect/registry.ts — resourceType → template + clinical category,
 * and the two builders: `buildSummary` (cheap, every entry) and `buildDetail` (on expand).
 *
 * ZERO React, ZERO DOM.
 */
import { isCodecDerived } from "../fhir-helpers.ts";
import { collectReferences, type BundleIndex, type IndexedEntry } from "./bundle-index.ts";
import { formatValue } from "./datatypes.ts";
import { TrackingCtx } from "./detail-ctx.ts";
import { clinicalTemplates } from "./templates/clinical.ts";
import { docsCoverageTemplates } from "./templates/docs-coverage.ts";
import { genericSummary, genericTemplate } from "./templates/generic.ts";
import { medsOrdersTemplates } from "./templates/meds-orders.ts";
import { peopleTemplates } from "./templates/people.ts";
import { resultsTemplates } from "./templates/results.ts";
import type {
  Category,
  ResourceDetail,
  ResourceSummary,
  ResourceTemplate,
  SummaryCtx,
  SummaryParts,
} from "./types.ts";

export const CATEGORY_LABELS: Record<Category, string> = {
  patient: "Patient & care team",
  problems: "Problems, allergies & history",
  medications: "Medications & immunizations",
  results: "Results & observations",
  orders: "Orders, procedures & goals",
  devices: "Devices",
  documents: "Documents, consent & provenance",
  coverage: "Coverage & insurance",
  other: "Other resources",
};

export const CATEGORY_ORDER: readonly Category[] = [
  "patient", "problems", "medications", "results", "orders", "devices", "documents", "coverage", "other",
];

const CATEGORY_BY_TYPE: Record<string, Category> = {
  Patient: "patient", Practitioner: "patient", PractitionerRole: "patient", RelatedPerson: "patient",
  Organization: "patient", Group: "patient", Location: "patient", CareTeam: "patient", Person: "patient",
  Condition: "problems", AllergyIntolerance: "problems", FamilyMemberHistory: "problems", Flag: "problems",
  DetectedIssue: "problems", BodyStructure: "problems", AdverseEvent: "problems", ClinicalImpression: "problems",
  Medication: "medications", MedicationRequest: "medications", MedicationStatement: "medications",
  MedicationAdministration: "medications", MedicationDispense: "medications", Immunization: "medications",
  ImmunizationRecommendation: "medications",
  Observation: "results", DiagnosticReport: "results", ImagingStudy: "results", Specimen: "results",
  MolecularSequence: "results", QuestionnaireResponse: "results",
  ServiceRequest: "orders", Procedure: "orders", Goal: "orders", CarePlan: "orders",
  VisionPrescription: "orders", NutritionOrder: "orders", Encounter: "orders", Appointment: "orders",
  Device: "devices", DeviceUseStatement: "devices", DeviceUsage: "devices", DeviceMetric: "devices",
  DeviceRequest: "devices",
  Composition: "documents", Consent: "documents", Provenance: "documents", DocumentReference: "documents",
  Binary: "documents", List: "documents",
  Coverage: "coverage", InsurancePlan: "coverage", Claim: "coverage", ExplanationOfBenefit: "coverage",
  CoverageEligibilityResponse: "coverage",
};

export function categoryOf(resourceType: string): Category {
  return CATEGORY_BY_TYPE[resourceType] ?? "other";
}

const ALL_TEMPLATES: readonly ResourceTemplate[] = [
  ...peopleTemplates,
  ...clinicalTemplates,
  ...resultsTemplates,
  ...medsOrdersTemplates,
  ...docsCoverageTemplates,
];

const BY_TYPE = new Map<string, ResourceTemplate>();
for (const t of ALL_TEMPLATES) for (const rt of t.types) if (!BY_TYPE.has(rt)) BY_TYPE.set(rt, t);

export function templateFor(resourceType: string): ResourceTemplate {
  return BY_TYPE.get(resourceType) ?? genericTemplate;
}

export function registeredTypes(): string[] {
  return [...BY_TYPE.keys()].sort();
}

function summaryCtx(resource: any, index: BundleIndex): SummaryCtx {
  return {
    resource,
    resolve: (ref, container) => index.resolve(ref, container ?? resource),
    refVM: (ref, container) => index.refVM(ref, container ?? resource),
    titleOf: (r) => index.titleOf(r),
  };
}

/** Template summary with generic gap-filling; never throws (bad data → generic summary). */
export function summaryParts(resource: any, index: BundleIndex): SummaryParts {
  const ctx = summaryCtx(resource, index);
  const tpl = templateFor(String(resource?.resourceType ?? ""));
  let parts: SummaryParts;
  try {
    parts = tpl.summarize(ctx);
  } catch {
    parts = genericSummary(ctx);
  }
  if (!parts.title) parts = { ...parts, title: genericSummary(ctx).title };
  return parts;
}

/** Title function injected into BundleIndex. */
export function titleFor(resource: any, index: BundleIndex): string {
  return summaryParts(resource, index).title;
}

export function buildSummary(entry: IndexedEntry, index: BundleIndex): ResourceSummary {
  const r = entry.resource;
  const rt = String(r.resourceType ?? "Resource");
  const parts = summaryParts(r, index);
  const refTargets = new Set(collectReferences(r).map((x) => x.ref.reference));
  return {
    key: entry.key,
    resourceType: rt,
    id: r.id != null ? String(r.id) : "",
    fullUrl: entry.fullUrl,
    category: categoryOf(rt),
    derived: isCodecDerived(r),
    refCount: refTargets.size,
    ...parts,
  };
}

/**
 * Full card view model. `resource` may be a contained resource (then `entry` is its parent's
 * entry and summary key is derived from it).
 */
export function buildDetail(resource: any, index: BundleIndex, summary: ResourceSummary): ResourceDetail {
  const ctx = new TrackingCtx(resource, index);
  const tpl = templateFor(summary.resourceType);
  let facts: ResourceDetail["facts"] = [];
  let sections: ResourceDetail["sections"] = [];
  try {
    const parts = tpl.detail(ctx);
    facts = parts.facts;
    sections = parts.sections ?? [];
  } catch (err) {
    // A template bug must never hide data: fall back to the generic, fully lossless view.
    const fresh = new TrackingCtx(resource, index);
    const parts = genericTemplate.detail(fresh);
    facts = parts.facts;
    sections = [{ title: "Template error", tone: "warn", text: String((err as Error)?.message ?? err) }];
    ctx.taken.clear();
    for (const t of fresh.taken) ctx.taken.add(t);
  }
  const { extensions, modifierExtensions } = ctx.extensionTrees();
  const refsOut = collectReferences(resource).map(({ path, ref }) => ({ path, ref: index.refVM(ref, resource) }));
  const entry = index.get(summary.key);
  const refsIn =
    entry && entry.resource === resource
      ? index.refsIn(summary.key).map(({ fromKey }) => {
          const from = index.get(fromKey)!;
          return index.refVM({ reference: from.fullUrl || fromKey }, undefined);
        })
      : [];
  const narrative =
    resource?.text && typeof resource.text === "object"
      ? { status: String(resource.text.status ?? ""), xhtml: String(resource.text.div ?? "") }
      : undefined;
  const contained = (Array.isArray(resource?.contained) ? resource.contained : [])
    .filter((c: any) => c && typeof c === "object")
    .map((c: any, i: number) => {
      const rt = String(c.resourceType ?? "Resource");
      const parts = summaryParts(c, index);
      const sub: ResourceSummary = {
        key: `${summary.key}#${c.id ?? i}`,
        resourceType: rt,
        id: c.id != null ? String(c.id) : "",
        fullUrl: "",
        category: categoryOf(rt),
        derived: isCodecDerived(c),
        refCount: collectReferences(c).length,
        ...parts,
      };
      return buildDetail(c, index, sub);
    });
  const detail: ResourceDetail = {
    summary,
    facts,
    sections,
    refsOut,
    refsIn: dedupeRefs(refsIn),
    other: ctx.residualFacts(),
    extensions,
    modifierExtensions,
    contained,
  };
  if (narrative) detail.narrative = narrative;
  return detail;
}

function dedupeRefs<T extends { targetKey: string | null; reference: string }>(refs: T[]): T[] {
  const seen = new Set<string>();
  return refs.filter((r) => {
    const k = r.targetKey ?? r.reference;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Re-exported for templates that need ad-hoc lossless formatting. */
export { formatValue };
