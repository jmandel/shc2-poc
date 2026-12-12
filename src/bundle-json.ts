import { parseLex, type Lex } from "../tools/rigidity/json-lex.ts";

// Keep the editor, handoff and final encoder input independent of JS number
// formatting. A FHIR decimal of 1.50 carries different precision from 1.5.
export function writeLex(node: Lex, indent?: string): string {
  if (node.k === "num") return node.raw;
  if (node.k === "str" || node.k === "lit") return JSON.stringify(node.v);
  const next = indent === undefined ? undefined : indent + "  ";
  const parts =
    node.k === "arr"
      ? node.v.map((child) => writeLex(child, next))
      : [...node.v].map(([key, child]) => JSON.stringify(key) + (next ? ": " : ":") + writeLex(child, next));
  const inside =
    next && parts.length ? "\n" + next + parts.join(",\n" + next) + "\n" + indent : parts.join(",");
  return node.k === "arr" ? "[" + inside + "]" : "{" + inside + "}";
}

export function bundleJson(text: string, pretty = false) {
  const doc = JSON.parse(text);
  const root = parseLex(text);
  const bare = doc?.resourceType === "Bundle";
  const node = !bare && root.k === "obj" ? root.v.get("bundle") : root;
  if (!node || (!bare && doc?.bundle?.resourceType !== "Bundle")) throw Error("Expected a FHIR Bundle.");
  return writeLex(node, pretty ? "" : undefined);
}
