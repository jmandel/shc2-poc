// Sender-side budget steps for `fhir-generic` (`FhirGenericInput`).
// Pure, deterministic, and idempotent; never mutates input models.

import type { BudgetStep } from "../../src/budget.ts";
import type { FhirBundle, FhirGenericInput } from "./types.ts";
import { stripGeneratedNarrativesInPlace } from "./prepare.ts";

function cloneInput(model: FhirGenericInput): FhirGenericInput {
  return structuredClone(model);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function getBundle(model: FhirGenericInput): FhirBundle | undefined {
  return model.bundle;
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
    description: "Remove auto-generated FHIR Narrative objects whose status is 'generated' or 'extensions' (per http://hl7.org/fhir/narrative-status) across Bundle.entry[].resource, contained resources, and Composition.section[] (never touching status 'additional' or unknown statuses). The narratives are not restored on decode.",
    lossKind: "omission-only",
    clinicalRisk: "none",
    setsSubsetted: false,
    apply(model) {
      const next = cloneInput(model);
      const bundle = getBundle(next);
      if (!bundle) {
        return { model: next, changed: false, receipt: "No generated narratives present" };
      }
      const removed = stripGeneratedNarrativesInPlace(bundle);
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
    description: "Remove non-clinical server meta.versionId, meta.lastUpdated, and meta.source while keeping meta.profile, meta.tag (such as SUBSETTED), and meta.security. The removed values are not restored on decode.",
    lossKind: "omission-only",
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
