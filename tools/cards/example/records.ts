// Public synthetic records shared by the CLI and browser workshop. Draft from
// the first one only. Keep the rest out of closure and prediction generation.
import type { Bundle } from "../../../src/card-shape.ts";
import doses from "./doses.json";
import history from "../../../codecs/fhir-generic/examples/childhood-immunizations-2020.json";

export const original = doses as Bundle;
const extra: Bundle = structuredClone(original);
extra.entry[1].resource.vaccineCode.coding.unshift({ system: "https://other.example/local", code: "A1" });
extra.entry[1].resource.extension = [{ url: "https://other.example/score", valueDecimal: 1.25 }];
const missing = structuredClone(extra);
delete missing.entry[1].resource.occurrenceDateTime;
missing.entry[1].resource.occurrenceString = "Date unknown";

export const records = [
  ["strict", "Four doses", original],
  ["open", "Local additions", extra],
  ["generic", "Unknown date", missing],
  ["second", "Childhood history", history.bundle as Bundle],
] as const;

export function sampleText(bundle: Bundle) {
  return JSON.stringify(bundle, null, 2).replace('"valueDecimal": 1.25', '"valueDecimal": 1.2500');
}
