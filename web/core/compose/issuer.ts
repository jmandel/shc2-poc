import { CARD_SHAPES as shapes } from "./presets.ts";
import { compileShape, accepts, type Mode } from "../../../src/card-shape.ts";
import { preview, type AssessmentFn, type Candidate } from "../../../src/card-issuer.ts";
import { recommendedPack } from "../../../src/pack-catalog.ts";
import { recipes } from "../../../tools/cards/recipes.ts";
import { diffLex, parseLex } from "../../../tools/rigidity/json-lex.ts";
import { bundleJson } from "../../../src/bundle-json.ts";

const assessors = new Map<string, AssessmentFn>();
export const namedUses = shapes.map((s) => s.id);
export const GENERIC = "fhir-generic";
export const BASE = "a0-baseline";
export const packFor = (use: string) => recommendedPack(use) ?? BASE;
export const recipesFor = (use: string) => Object.hasOwn(recipes, use) ? recipes[use]! : [];

export interface Selection {
  cardUse: string;
  mode: Mode;
  recipe: number | null;
}

export interface SelectedContent {
  text: string;
  entries: number;
  assessment?: Candidate["assessment"];
  changes: Candidate["changes"];
}

export function selectContent(json: string, selection: Selection): SelectedContent {
  const text = bundleJson(json);
  const source = JSON.parse(text);
  const { cardUse, mode, recipe } = selection;
  if (cardUse === GENERIC)
    return { text, entries: source.entry?.length ?? 0, changes: [] };

  let assess = assessors.get(cardUse);
  if (!assess) {
    const shape = shapes.find((s) => s.id === cardUse);
    if (!shape) throw Error("Unknown shape " + cardUse);
    assess = compileShape(shape);
    assessors.set(cardUse, assess);
  }
  const steps = recipe === null ? [] : recipesFor(cardUse)[recipe];
  if (!steps) throw Error("Unknown thinning selection");
  if (!Array.isArray(source.entry)) throw Error("This card type requires a Bundle with entries.");
  if (steps.length && diffLex(parseLex(text), parseLex(JSON.stringify(source)), 1).length)
    throw Error("This recipe could change numeric precision. Keep the full Bundle or thin it upstream.");
  // The sample transforms assume the strict fixture shapes. This is a
  // precondition of these recipes, independent of the final issuance mode.
  if (steps.length && assess(source).match !== "strict")
    throw Error("Demo recipes require strict input. Keep the full Bundle for open issuance.");
  const { bundle, assessment, issues, changes } = preview(source, assess, steps);
  if (!accepts(assessment, mode) || issues.length) {
    const reasons = [...assessment.coreIssues, ...(mode === "strict" ? assessment.strictIssues : []), ...issues];
    throw Error("Cannot issue " + cardUse + " in " + mode + " mode. " + reasons.join(". "));
  }
  return { text: changes.length ? JSON.stringify(bundle) : text, entries: bundle.entry.length, assessment, changes };
}
