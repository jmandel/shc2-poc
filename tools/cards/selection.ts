// Shared browser and CLI selection. A failed operation returns no replacement.
// The caller retains the original JSON and chooses authentication separately.
import { compactGuidance } from "../../src/compact-guidance.ts";
import { bundleJson } from "../../src/bundle-json.ts";
import type { Mode } from "../../src/card-shape.ts";
import {
  localAddressIssues,
  preview,
  requireMatch,
  type AssessmentFn,
  type Candidate,
  type ThinningStep,
} from "../../src/card-issuer.ts";
import { type OrderConsent, type OrderReceipt, orderCollection } from "../../src/issuer-order.ts";
import { cycleOrder, cycleOrderId } from "../../codecs/cycle-log/order.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";

export const GENERIC = "fhir-generic";
export interface SelectionPolicy {
  cardUse: string;
  mode: Mode;
  order?: OrderConsent | null;
  steps?: readonly ThinningStep[];
  assess?: AssessmentFn;
}
export interface SelectedContent {
  text: string;
  entries: number;
  assessment?: Candidate["assessment"];
  guidance: ReturnType<typeof compactGuidance>;
  changes: Candidate["changes"];
  stages: Candidate["stages"];
  ordering?: OrderReceipt;
  orderedText?: string;
}

export function reviewSelection(json: string, policy: SelectionPolicy): SelectedContent {
  const { cardUse, mode, order, steps = [], assess } = policy;
  const text = bundleJson(json);
  const source = JSON.parse(text);
  const guidance = compactGuidance(source);
  if (cardUse === GENERIC) {
    if (order || steps.length) throw Error("Generic issuance keeps the supplied Bundle");
    const issues = localAddressIssues(source);
    if (issues.length) throw Error("Cannot issue generic FHIR. " + issues.join(". "));
    return { text, entries: source.entry?.length ?? 0, guidance, changes: [], stages: [] };
  }
  if (!assess) throw Error("A specialty claim requires a shape");
  if (!Array.isArray(source.entry)) throw Error("This card type requires a Bundle with entries.");
  if (order && cardUse !== "cycle-log") throw Error("No ordering recipe for " + cardUse);
  if ((order || steps.length) && (source.signature || JSON.parse(json).signature))
    throw Error("Change the unsigned source before signing.");
  const sourceCheck = order ? preview(source, assess) : undefined;
  if (sourceCheck) requireMatch(sourceCheck, mode, cardUse);
  const ordered = order ? orderCollection(text, cycleOrderId, cycleOrder, order) : undefined;
  const selected = ordered?.text ?? text;
  const prepared = ordered ? JSON.parse(selected) : source;
  const final = preview(prepared, assess, steps, {
    mode,
    beforeThinning(assessment) {
      // Object recipes cannot reproduce every numeric token. Refuse before
      // touching a token whose precision or spelling could change.
      if (diffLex(parseLex(selected), parseLex(JSON.stringify(prepared)), 1).length)
        throw Error("This recipe could change numeric precision. Keep the full Bundle or thin it upstream.");
      if (assessment.match !== "strict")
        throw Error("Demo recipes require strict input. Keep the full Bundle for open issuance.");
    },
  });
  requireMatch(final, mode, cardUse);
  const stages = final.stages;
  if (sourceCheck) {
    stages[0]!.step = cycleOrderId;
    stages.unshift(sourceCheck.stages[0]!);
  }
  return {
    text: final.changes.length ? JSON.stringify(final.bundle) : selected,
    entries: final.bundle.entry.length,
    assessment: final.assessment,
    guidance,
    changes: final.changes,
    stages,
    ...(ordered && { ordering: ordered.receipt, orderedText: ordered.text }),
  };
}
