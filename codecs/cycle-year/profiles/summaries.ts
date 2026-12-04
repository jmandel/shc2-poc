/**
 * summaries.ts — a human-readable summary of each profile, from shapes.ts alone (no R4
 * definitions): its title, the model part it carries, each allowed element with its constraint
 * in words, the closure sentence, and its invariants in words.
 */
import { INVARIANTS } from "./invariants.ts";
import { PREFIX, SD_URL, SHAPES, VALUE_SETS, VS_URL, type Rule, type Shape } from "./shapes.ts";

type Json = any;
export interface Summary {
  name: string; title: string; url: string; resourceType: string; model: string; description: string;
  /** Each allowed element (relative to the resource) and its constraint in words. */
  elements: { path: string; text: string }[];
  /** The rules stated as invariants, in words. */
  invariants: { key: string; text: string }[];
  closed: string;
}

const vsTitle = (url: string) => VALUE_SETS.find((v) => VS_URL(PREFIX + v.name) === url)?.title ?? url;
function card(r: Rule): string {
  const min = r.min ?? 0, max = r.max ?? "*";
  if (min === 1 && max === "1") return "required";
  if (min === 0 && max === "1") return "optional";
  if (max === "*") return min ? `at least ${min}` : "any number";
  return `${min} to ${max}`;
}
function words(path: string, r: Rule): string {
  const parts: string[] = [];
  if (r.min != null || r.max != null) parts.push(card(r));
  if (r.types) parts.push(`as ${r.types.join(" or ")}`);
  if (r.fixed != null) parts.push(`always ${JSON.stringify(r.fixed)}`);
  if (r.binding) parts.push(r.binding.strength === "required" ? `one of "${vsTitle(r.binding.valueSet)}"` : `preferably from "${vsTitle(r.binding.valueSet)}" (any concept allowed)`);
  if (r.maxLength != null) parts.push(`at most ${r.maxLength} characters`);
  if (r.minValue != null && r.maxValue != null) parts.push(`from ${r.minValue} to ${r.maxValue}`);
  if (r.slices) parts.push(`one entry per resource, each conforming to exactly one of: ${r.slices.map((s) => `${SHAPES.find((x) => x.name === PREFIX + s.name)?.title ?? s.name} (${s.min === 1 && s.max === "1" ? "exactly one" : s.min === 0 && s.max === "1" ? "at most one" : "any number"})`).join(", ")}`);
  if (/\.id$/.test(path) && path.split(".").length === 2) parts.push("any id (addressing; carries no meaning)");
  if (/\.reference$/.test(path)) parts.push("in any form that resolves within the Bundle (cy-b-references)");
  return parts.join("; ");
}
export function summary(s: Shape): Summary {
  return {
    name: s.name, title: s.title, url: SD_URL(s.name), resourceType: s.type, model: s.model, description: s.description,
    elements: Object.entries(s.rules).map(([path, r]) => ({ path: path.slice(s.type.length + 1), text: words(path, r) })),
    invariants: s.invariants.map((k) => ({ key: k, text: INVARIANTS.get(k)?.human ?? k })),
    closed: "Every other element, every extension and modifierExtension, and every other type of a choice element is not allowed (max 0).",
  };
}
export const summaries = (): Summary[] => SHAPES.map(summary);

/** One profile's summary as Markdown, for a page or a README. */
export function summaryMarkdown(x: Summary): string {
  return [
    `## ${x.title}`, "", `\`${x.url}\` (${x.resourceType}). Model part: ${x.model}.`, "", x.description, "",
    "| element | constraint |", "|---|---|", ...x.elements.map((e) => `| \`${e.path}\` | ${e.text} |`), "",
    x.closed, "", ...(x.invariants.length ? ["Rules:", "", ...x.invariants.map((i) => `- \`${i.key}\`: ${i.text}`)] : []), "",
  ].join("\n");
}

