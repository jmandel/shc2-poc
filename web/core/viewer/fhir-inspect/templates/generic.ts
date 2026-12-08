/**
 * web/core/viewer/fhir-inspect/templates/generic.ts — Structured fallback template used for
 * any resourceType without a dedicated template (and to fill gaps a template's summary
 * leaves empty). Shows EVERY field as a fact, so unknown/future resources are fully visible.
 */
import { formatObsValue } from "../../fhir-helpers.ts";
import { ccKey, ccText, dateOf, humanNameText, isObj, statusVM, structFacts } from "../datatypes.ts";
import { SHELL_KEYS } from "../detail-ctx.ts";
import type { DetailCtx, ResourceTemplate, SummaryCtx, SummaryParts } from "../types.ts";

const DATE_FIELDS = [
  "effectiveDateTime", "effectivePeriod", "effectiveInstant", "occurrenceDateTime", "occurrencePeriod",
  "performedDateTime", "performedPeriod", "onsetDateTime", "onsetPeriod", "recordedDate", "recorded",
  "authoredOn", "issued", "dateTime", "date", "created", "dateWritten", "started", "timingPeriod",
  "timingDateTime", "period", "birthDate",
] as const;

const TITLE_CONCEPTS = ["code", "vaccineCode", "medicationCodeableConcept", "type", "category", "description"] as const;

export function genericTitle(r: any, ctx: SummaryCtx | DetailCtx): string {
  if (!isObj(r)) return "Resource";
  if (r.name != null) {
    const n = typeof r.name === "string" ? r.name : humanNameText(r.name);
    if (n) return n;
  }
  for (const k of TITLE_CONCEPTS) {
    const t = ccText(Array.isArray(r[k]) ? r[k][0] : r[k]);
    if (t) return t;
  }
  const med = r.medication ?? r.medicationReference;
  if (isObj(med)) {
    const concept = ccText(med.concept ?? med);
    if (concept) return concept;
    const target = ctx.resolve(med, r);
    if (target) return ctx.titleOf(target);
  }
  if (typeof r.title === "string" && r.title) return r.title;
  return String(r.resourceType ?? "Resource");
}

export function genericSummary(ctx: SummaryCtx): SummaryParts {
  const r = ctx.resource;
  const out: SummaryParts = { title: genericTitle(r, ctx) };
  const status = statusVM(r.status) ?? statusVM(r.clinicalStatus) ?? statusVM(r.lifecycleStatus);
  if (status) out.status = status;
  for (const f of DATE_FIELDS) {
    const d = dateOf(r[f]);
    if (d) {
      out.date = d;
      break;
    }
  }
  const val = formatObsValue(r);
  if (val) out.headline = val;
  if (typeof r.valueQuantity?.value === "number") {
    out.numeric = { value: r.valueQuantity.value, unit: String(r.valueQuantity.unit ?? r.valueQuantity.code ?? "") };
  }
  const groupConcept = r.code ?? r.vaccineCode ?? r.medicationCodeableConcept;
  const key = ccKey(groupConcept);
  if (key) out.group = { key, label: ccText(groupConcept) || key };
  return out;
}

export const genericTemplate: ResourceTemplate = {
  id: "generic",
  types: [],
  summarize: genericSummary,
  detail(ctx) {
    const r = ctx.resource;
    const rest: Record<string, any> = {};
    for (const k of Object.keys(r ?? {})) {
      if (SHELL_KEYS.has(k) || k.startsWith("_")) continue;
      rest[k] = r[k];
      ctx.take(k);
    }
    return { facts: structFacts(rest, { refVM: (x) => ctx.refVM(x) }) };
  },
};
