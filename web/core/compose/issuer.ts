import { loadPreparation } from "../../../src/preparation.ts";
import { CARD_SHAPES as shapes } from "./presets.ts";
import { compileShape, type Mode } from "../../../src/card-shape.ts";
import type { AssessmentFn } from "../../../src/card-issuer.ts";
import type { OrderConsent } from "../../../src/issuer-order.ts";
export { BASE, packFor } from "../../../tools/cards/release.ts";
import { recipes } from "../../../tools/cards/recipes.ts";
import { reviewSelection, type SelectedContent } from "../../../tools/cards/selection.ts";
export { GENERIC, type SelectedContent } from "../../../tools/cards/selection.ts";

const assessors = new Map<string, AssessmentFn>();
export const namedUses = shapes.map((s) => s.id);
export const recipesFor = (use: string) => (Object.hasOwn(recipes, use) ? recipes[use]! : []);

export interface Selection {
  cardUse: string;
  mode: Mode;
  recipe: number | null;
  order?: OrderConsent | null;
}

export function selectContent(json: string, selection: Selection): SelectedContent {
  const { cardUse, mode, recipe, order } = selection;
  let assess = assessors.get(cardUse);
  const shape = shapes.find((s) => s.id === cardUse);
  if (shape && !assess) {
    assess = compileShape(shape);
    assessors.set(cardUse, assess);
  }
  const steps = recipe === null ? [] : recipesFor(cardUse)[recipe];
  if (!steps) throw Error("Unknown thinning selection");
  return reviewSelection(json, { cardUse, mode, order, assess, steps });
}

export async function selectWithPreparation(json: string, selection: Selection) {
  if (selection.recipe !== null || selection.order) await loadPreparation(selection.cardUse);
  return selectContent(json, selection);
}
