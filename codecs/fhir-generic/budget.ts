// Sender-side budget steps for `fhir-generic` (`FhirGenericInput`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { FhirBundle, FhirGenericEnvelope, FhirGenericInput } from "./model.d.ts";

function cloneInput(model: FhirGenericInput): FhirGenericInput {
  return structuredClone(model);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isBareBundle(model: FhirGenericInput): model is FhirBundle {
  return isPlainObject(model) && model.resourceType === "Bundle";
}

function getBundle(model: FhirGenericInput): FhirBundle | undefined {
  if (isBareBundle(model)) return model;
  const env = model as FhirGenericEnvelope;
  return env.bundle;
}

function isGeneratedNarrative(val: unknown): boolean {
  return isPlainObject(val) && val.status === "generated";
}

function stripGeneratedInSections(sections: unknown[]): number {
  let count = 0;
  for (const sec of sections) {
    if (!isPlainObject(sec)) continue;
    if (isGeneratedNarrative(sec.text)) {
      delete sec.text;
      count++;
    }
    if (Array.isArray(sec.section)) {
      count += stripGeneratedInSections(sec.section);
    }
  }
  return count;
}

function stripGeneratedInResource(res: unknown): number {
  if (!isPlainObject(res)) return 0;
  let count = 0;
  if (isGeneratedNarrative(res.text)) {
    delete res.text;
    count++;
  }
  if (Array.isArray(res.contained)) {
    for (const c of res.contained) {
      count += stripGeneratedInResource(c);
    }
  }
  if (res.resourceType === "Composition" && Array.isArray(res.section)) {
    count += stripGeneratedInSections(res.section);
  }
  if (res.resourceType === "Bundle" && Array.isArray(res.entry)) {
    for (const entry of res.entry) {
      if (isPlainObject(entry) && entry.resource !== undefined) {
        count += stripGeneratedInResource(entry.resource);
      }
    }
  }
  return count;
}

const SERVER_META_KEYS = ["versionId", "lastUpdated", "source"] as const;

function stripServerMetaObject(container: Record<string, unknown>): number {
  if (!isPlainObject(container.meta)) return 0;
  const meta = container.meta;
  let removed = 0;
  for (const key of SERVER_META_KEYS) {
    if (key in meta) {
      delete meta[key];
      removed++;
    }
  }
  if (removed > 0 && Object.keys(meta).length === 0) {
    delete container.meta;
  }
  return removed;
}

function stripServerMetaInResource(res: unknown): number {
  if (!isPlainObject(res)) return 0;
  let removed = stripServerMetaObject(res);
  if (Array.isArray(res.contained)) {
    for (const c of res.contained) {
      removed += stripServerMetaInResource(c);
    }
  }
  if (res.resourceType === "Bundle" && Array.isArray(res.entry)) {
    for (const entry of res.entry) {
      if (isPlainObject(entry) && entry.resource !== undefined) {
        removed += stripServerMetaInResource(entry.resource);
      }
    }
  }
  return removed;
}

export const BUDGET_STEPS: readonly BudgetStep<FhirGenericInput>[] = [
  {
    id: "strip-generated-narratives",
    label: "Strip generated XHTML narratives",
    description: "Remove FHIR Narrative objects whose status is strictly 'generated' across Bundle.entry[].resource, contained resources, and Composition.section[] (never touching status 'additional' or 'extensions').",
    lossKind: "lossless-semantic",
    clinicalRisk: "none",
    setsSubsetted: false,
    apply(model) {
      const next = cloneInput(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No generated narratives present" };
      }
      const removed = stripGeneratedInResource(bundle);
      if (removed === 0) {
        return { model: next, changed: false, receipt: "No generated narratives present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Stripped ${removed} generated narrative(s) (preserved non-generated narratives)`,
      };
    },
  },
  {
    id: "strip-server-meta",
    label: "Strip server meta timestamps/versions",
    description: "Remove non-clinical server meta.versionId, meta.lastUpdated, and meta.source while preserving meta.profile, meta.tag (such as SUBSETTED), and meta.security.",
    lossKind: "lossless-semantic",
    clinicalRisk: "none",
    setsSubsetted: false,
    apply(model) {
      const next = cloneInput(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No server meta fields present" };
      }
      const removed = stripServerMetaInResource(bundle);
      if (removed === 0) {
        return { model: next, changed: false, receipt: "No server meta fields present" };
      }
      return {
        model: next,
        changed: true,
        receipt: `Stripped ${removed} server meta field(s) (preserved profile, tag, and security)`,
      };
    },
  },
];
