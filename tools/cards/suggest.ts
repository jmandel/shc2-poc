// Materialize reviewable Pack hints. Only public conformance artifacts enter
// this step. It never scans patient examples or infers requirements.
import { readFileSync } from "node:fs";
import type { Shape } from "../../src/card-shape.ts";

interface Element {
  path: string;
  max?: string;
  binding?: { valueSet?: string };
  [key: string]: unknown;
}

interface Definition {
  resourceType: "StructureDefinition";
  type: string;
  url: string;
  differential?: { element: Element[] };
}

interface Expansion {
  resourceType: "ValueSet";
  url: string;
  version?: string;
  expansion?: {
    total?: number;
    offset?: number;
    contains?: { system?: string; code?: string; display?: string; contains?: unknown }[];
  };
}

export function suggest(shape: Shape, artifacts: (Definition | Expansion)[]) {
  const predict: Record<string, unknown[]> = { "Bundle.type": [shape.type] };
  const systems = new Map<string, Map<string, string>>();
  const warnings: string[] = [];
  for (const sd of artifacts) {
    if (sd.resourceType === "ValueSet") continue;
    if (sd.resourceType !== "StructureDefinition" || !sd.differential?.element)
      throw Error("Supply StructureDefinitions with differentials and expanded ValueSets");
    if (!Object.hasOwn(shape.closure.fields, sd.type))
      throw Error("Resource outside strict shape: " + sd.type);
    for (const e of sd.differential.element) {
      if (e.max === "0") continue;
      const { path } = e;
      if (path !== sd.type && !path.startsWith(sd.type + ".")) throw Error("Unexpected path " + path);
      const key = Object.keys(e).find((k) => /^(fixed|pattern)[A-Z]/.test(k));
      if (key) {
        // A fixed/pattern value for one repeating item cannot predict the
        // entire list. Without effective cardinality, leave it for review.
        if (path === sd.type || path.includes("[x]") || e.max !== "1" || /Decimal$/.test(key))
          warnings.push("Review " + path + " manually (" + key + ")");
        else {
          const choices = (predict[path] ??= []);
          if (!choices.some((v) => JSON.stringify(v) === JSON.stringify(e[key]))) choices.push(e[key]);
        }
      }
      const binding = e.binding?.valueSet;
      if (!binding) continue;
      const matches = artifacts.filter((a): a is Expansion =>
        a.resourceType === "ValueSet" && (a.url === binding || a.url + "|" + a.version === binding));
      const expansion = matches.length === 1 ? matches[0]!.expansion : undefined;
      const terms = expansion?.contains;
      if (!terms?.length || terms.length > 256 || expansion?.offset || expansion?.total !== terms.length ||
          terms.some((t) => t.contains || !t.system || !t.code)) {
        warnings.push("Supply a small complete flat expansion or select a shared system for " + binding);
        continue;
      }
      for (const t of terms) {
        const codes = systems.get(t.system!) ?? new Map<string, string>();
        if (codes.has(t.code!) && codes.get(t.code!) !== (t.display ?? ""))
          throw Error("Conflicting preferred terms for " + t.system + "|" + t.code);
        codes.set(t.code!, t.display ?? "");
        systems.set(t.system!, codes);
      }
    }
  }
  const concepts = [...systems].map(([system, codes]) => ({ system, terms: [...codes] }));
  return { source: { id: shape.id, predict, ...(concepts.length ? { concepts } : {}) }, warnings };
}

if (import.meta.main) {
  const [shape, ...files] = process.argv.slice(2);
  if (!shape) throw Error("Usage: suggest SHAPE.json [STRUCTUREDEFINITION.json VALUESET.json ...]");
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
  const { source, warnings } = suggest(read(shape), files.map(read));
  for (const w of warnings) console.error(w);
  console.log(JSON.stringify(source, null, 2));
}
