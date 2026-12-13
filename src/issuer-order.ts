import { prepareBundle } from "./preparation.ts";
import { cycleOrderId } from "../codecs/cycle-log/order.ts";

// This consent is a statement by the issuer about semantics that cannot be
// determined by inspecting a collection. Never infer it from address spelling.
export interface OrderConsent {
  incidental: true;
  addresses: "resource-index" | "stable";
}
export interface OrderReceipt {
  recipe: string;
  addresses: OrderConsent["addresses"];
  /** For each new position, the exact old position of that occurrence. */
  sourceIndices: number[];
  moves: number;
  referencesChecked: number;
  rewrites: { path: string; from: string; to: string }[];
}

export function orderCollection(text: string, consent: OrderConsent) {
  return prepareBundle<OrderReceipt>("cycle-log", cycleOrderId, text, consent);
}
