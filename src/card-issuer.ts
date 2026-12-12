import type { BudgetStep } from "./budget.ts";
import { accepts, type Assessment, type Bundle, type Mode } from "./card-shape.ts";

export interface ThinningStep {
  id: string;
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

// Check local identities on both sides of thinning. Relative REST references
// belong to the referring server. A matching Type/id on another server is
// never sufficient. This does not attempt to dereference external resources.
export function referenceIssues(bundle: Bundle, source: Bundle = bundle): string[] {
  function index(b: Bundle) {
    return new Map(b.entry.map((e, i) => [e.fullUrl ?? "resource:" + i, e.resource]));
  }
  const current = index(bundle);
  const original = source === bundle ? current : index(source);
  const issues = new Set<string>();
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
  bundle: Bundle;
  changes: { step: string; receipt: string }[];
  assessment: Assessment;
  issues: string[];
}

// Preview one explicit issuer selection. No retry, automatic mode switch, or
// implicit selection based on byte count. Validation always sees final content.
export function preview(source: Bundle, assess: AssessmentFn, steps: readonly ThinningStep[] = []): Candidate {
  let bundle = structuredClone(source);
  const changes: Candidate["changes"] = [];
  for (const step of steps) {
    const before = JSON.stringify(bundle);
    const result = step.apply(bundle);
    bundle = result.bundle;
    if (bundle?.resourceType !== "Bundle" || !Array.isArray(bundle.entry))
      throw Error("Invalid result from " + step.id);
    if (JSON.stringify(bundle) !== before) changes.push({ step: step.id, receipt: result.receipt });
  }
  return { bundle, changes, assessment: assess(bundle), issues: referenceIssues(bundle, source) };
}

export async function issue<T>(
  source: Bundle,
  assess: AssessmentFn,
  mode: Mode,
  steps: readonly ThinningStep[],
  encode: (selected: Bundle) => Promise<T>,
) {
  const candidate = preview(source, assess, steps);
  const { assessment, issues } = candidate;
  if (!accepts(assessment, mode) || issues.length)
    throw Error(
      "Cannot issue in " +
        mode +
        " mode: " +
        [...assessment.coreIssues, ...assessment.strictIssues, ...issues].join(", "),
    );
  return { candidate, result: await encode(candidate.bundle) };
}
