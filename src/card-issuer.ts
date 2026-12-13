import { diffLex, parseLex } from "../tools/rigidity/json-lex.ts";
import { localAddressIssue } from "./local-address.ts";
import type { BudgetStep } from "./budget.ts";
import { accepts, type Assessment, type Bundle, type Mode } from "./card-shape.ts";

export interface ThinningStep {
  id: string;
  applyText?(text: string): { text: string; changed: boolean; receipt: string; warnings: string[] };
  apply(bundle: Bundle): { bundle: Bundle; receipt: string };
}

// Only adapt recipes that operate directly on FHIR. Never run fromBundle() to
// turn an open input into a narrower model. The link is outside the step.
export function bundleRecipe(step: BudgetStep<any>): ThinningStep {
  return {
    id: step.id,
    apply(bundle) {
      const result = step.apply({ bundle });
      if (!result.model.bundle) throw Error("Recipe removed the Bundle");
      return { bundle: result.model.bundle, receipt: result.receipt };
    },
  };
}

export function localAddressIssues(bundle: Bundle): string[] {
  const issues: string[] = [];
  if (!Array.isArray(bundle.entry)) return issues;
  for (const [i, entry] of bundle.entry.entries()) {
    const issue = localAddressIssue(entry?.fullUrl, entry?.resource?.id);
    if (issue) issues.push(`entry[${i}].${issue}`);
  }
  return issues;
}

// Check local identities on both sides of thinning. Relative REST references
// belong to the referring server. A matching Type/id on another server is
// never sufficient. This does not attempt to dereference external resources.
export function referenceIssues(bundle: Bundle, source: Bundle = bundle): string[] {
  function index(b: Bundle) {
    return new Map(b.entry.map((e, i) => [e.fullUrl ?? "resource:" + i, e.resource]));
  }
  const current = index(bundle);
  const original = source === bundle ? current : index(source);
  const issues = new Set(localAddressIssues(bundle));
  if (current.size !== bundle.entry.length || original.size !== source.entry.length)
    issues.add("Ambiguous entry identities");
  function visit(obj: any, base: string | undefined) {
    if (!obj || typeof obj !== "object") return;
    const ref = obj.reference;
    if (typeof ref === "string" && !ref.startsWith("#")) {
      const name = base && /^[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+$/.test(ref) ? base + ref : ref;
      const before = original.get(name),
        after = current.get(name);
      if (!after && (before || /^resource:\d+$/.test(name))) issues.add("Missing entry " + name);
      if (before && after && (before.resourceType !== after.resourceType || before.id !== after.id))
        issues.add("Changed target " + name);
    }
    for (const v of Object.values(obj)) visit(v, base);
  }
  for (const e of bundle.entry) {
    const base = e.fullUrl?.match(/^(https?:\/\/.+\/)[A-Z][A-Za-z0-9]+\/[A-Za-z0-9.-]+$/)?.[1];
    visit(e.resource, base);
  }
  return [...issues];
}

export type AssessmentFn = (bundle: Bundle) => Assessment;
export interface Candidate {
  text?: string;
  bundle: Bundle;
  changes: { step: string; receipt: string; warnings?: string[] }[];
  stages: { step: string; entries: number; assessment: Assessment; issues: string[] }[];
  assessment: Assessment;
  issues: string[];
}

// Preview one explicit issuer selection. No retry, automatic mode switch, or
// implicit selection based on byte count. Validation always sees final content.
export function preview(
  input: Bundle | string,
  assess: AssessmentFn,
  steps: readonly ThinningStep[] = [],
  { mode = "open", beforeThinning }: { mode?: Mode; beforeThinning?: (assessment: Assessment) => void } = {},
): Candidate {
  let text = typeof input === "string" ? input : undefined;
  const source: Bundle = typeof input === "string" ? JSON.parse(input) : input;
  let bundle = structuredClone(source);
  const changes: Candidate["changes"] = [];
  const stages: Candidate["stages"] = [];
  function review(step: string) {
    const assessment = assess(bundle);
    const issues = referenceIssues(bundle, source);
    stages.push({ step, entries: bundle.entry.length, assessment, issues });
    return { assessment, issues };
  }
  let result = review("source");
  if (steps.length) beforeThinning?.(result.assessment);
  for (const step of steps) {
    if (!accepts(result.assessment, mode) || result.issues.length) break;
    if (step.applyText && text !== undefined) {
      const applied = step.applyText(text);
      text = applied.text;
      bundle = JSON.parse(text);
      if (applied.changed) changes.push({ step: step.id, receipt: applied.receipt, warnings: applied.warnings });
    } else {
      const before = JSON.stringify(bundle);
      // Object-only extensions cannot express all FHIR number spellings.
      // Check at this boundary, including after any earlier portable steps.
      if (text !== undefined && diffLex(parseLex(text), parseLex(before), 1).length)
        throw Error("This recipe could change numeric precision. Keep the full Bundle or thin it upstream.");
      const applied = step.apply(bundle);
      bundle = applied.bundle;
      if (JSON.stringify(bundle) !== before) {
        changes.push({ step: step.id, receipt: applied.receipt });
        if (text !== undefined) text = JSON.stringify(bundle);
      }
    }
    if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry))
      throw Error("Invalid result from " + step.id);
    result = review(step.id);
  }
  return { bundle, changes, stages, ...result, text };
}

export function requireMatch(candidate: Candidate, mode: Mode, cardUse = "") {
  const { assessment, issues } = candidate;
  if (accepts(assessment, mode) && !issues.length) return;
  const reasons = [
    ...assessment.coreIssues,
    ...(mode === "strict" ? assessment.strictIssues : []),
    ...issues,
  ];
  throw Error(
    "Cannot issue " + (cardUse ? cardUse + " " : "") + "in " + mode + " mode. " + reasons.join(". "),
  );
}

export async function issue<T>(
  source: Bundle,
  assess: AssessmentFn,
  mode: Mode,
  steps: readonly ThinningStep[],
  encode: (selected: Bundle) => Promise<T>,
) {
  const candidate = preview(source, assess, steps, { mode });
  requireMatch(candidate, mode);
  return { candidate, result: await encode(candidate.bundle) };
}
