// The "Input model" page, written at build time from the model's own published files:
//   codecs/cycle-year/model.d.ts           the normative definition (TypeScript types and their comments)
//   codecs/cycle-year/model.schema.json    JSON Schema 2020-12, derived from the types
//   codecs/cycle-year/examples/            a teaching example and one model per persona
// The field reference is generated from the schema's titles, descriptions, enumerations and bounds,
// and the rules a schema cannot express from its description, so the page cannot drift from them.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { esc, page } from "./layout.ts";
import { tocHtml } from "./docs.ts";
import { PAGE_NAMES } from "./shared/terms.ts";

const dir = join(import.meta.dir, "../codecs/cycle-year");
export const MODEL_FILES = {
  types: join(dir, "model.d.ts"),
  schema: join(dir, "model.schema.json"),
  examples: join(dir, "examples"),
  teaching: join(dir, "examples/minimal-teaching.model.json"),
  teachingNotes: join(dir, "examples/minimal-teaching.model.md"),
};
export const modelFilesPresent = () => existsSync(MODEL_FILES.types) && existsSync(MODEL_FILES.schema) && existsSync(MODEL_FILES.teaching);

/* ---------------- TypeScript, coloured at build time ---------------- */

const KEYWORDS = /\b(export|interface|type|readonly|extends|null|string|number|boolean)\b/g;
/** Comments, strings and keywords marked up; everything else plain. No client-side highlighter. */
export function highlightTs(src: string): string {
  const out: string[] = [];
  const re = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*)|("(?:[^"\\\n]|\\.)*")/g;
  let at = 0;
  for (const m of src.matchAll(re)) {
    out.push(esc(src.slice(at, m.index)).replace(KEYWORDS, `<span class="k">$1</span>`));
    out.push(m[1] ? `<span class="c">${esc(m[1])}</span>` : `<span class="s">${esc(m[2]!)}</span>`);
    at = m.index! + m[0].length;
  }
  out.push(esc(src.slice(at)).replace(KEYWORDS, `<span class="k">$1</span>`));
  return out.join("");
}

/* ---------------- the field reference, from the schema ---------------- */

type Node = Record<string, any>;
const defName = (ref: string) => ref.replace(/^#\/\$defs\//, "");
const defLink = (name: string) => `<a href="#def-${esc(name)}"><code>${esc(name)}</code></a>`;
const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

/** A short description of a schema node's type, with links to its definitions. */
function typeOf(n: Node | undefined): string {
  if (!n) return "any";
  if (n.$ref) return defLink(defName(n.$ref));
  if (n.const !== undefined) return `<code>${esc(JSON.stringify(n.const))}</code>`;
  if (n.enum) return n.enum.map((v: unknown) => `<code>${esc(JSON.stringify(v))}</code>`).join(", ");
  if (n.allOf) {
    const pos = (n.allOf as Node[]).filter((x) => !x.not).map(typeOf);
    const neg = (n.allOf as Node[]).filter((x) => x.not).map((x) => typeOf(x.not));
    return `${pos.join(" and ") || "any"}${neg.length ? `, not ${neg.join(" or ")}` : ""}`;
  }
  for (const k of ["anyOf", "oneOf"]) if (n[k]) {
    const parts = (n[k] as Node[]).map((x) => (x.type === "null" ? "null" : typeOf(x)));
    if (n.type === "string" && (n[k] as Node[]).every((x) => x.const !== undefined)) return "one of the values below";
    return parts.join(" or ");
  }
  const types: string[] = Array.isArray(n.type) ? n.type : n.type ? [n.type] : [];
  const nonNull = types.filter((t) => t !== "null");
  let t = nonNull.join(" or ") || "any";
  if (nonNull.includes("array")) {
    const it = n.items as Node | undefined;
    const alts = (it?.anyOf ?? it?.oneOf) as Node[] | undefined;
    const nullable = alts?.some((x) => x.type === "null");
    const inner = nullable ? alts!.filter((x) => x.type !== "null").map(typeOf).join(" or ") : typeOf(it);
    t = `array of ${inner}${nullable ? " (null: not recorded that day)" : ""}`;
  }
  if (nonNull.includes("object") && n.additionalProperties && typeof n.additionalProperties === "object") t = `object: concept key → ${typeOf(n.additionalProperties)}`;
  return types.includes("null") ? `${t} or null` : t;
}

/** Bounds a reader needs: ranges, sizes, patterns. */
function boundsOf(n: Node): string {
  const b: string[] = [];
  if (n.minimum !== undefined || n.maximum !== undefined) b.push(`${n.minimum ?? "…"}–${n.maximum ?? "…"}`);
  if (n.maxItems !== undefined) b.push(`at most ${n.maxItems} items`);
  if (n.maxLength !== undefined) b.push(`at most ${n.maxLength} characters`);
  if (n.items && (n.items.minimum !== undefined || n.items.maximum !== undefined)) b.push(`each ${n.items.minimum ?? "…"}–${n.items.maximum ?? "…"}`);
  if (n.items?.maxItems !== undefined) b.push(`at most ${n.items.maxItems} a day`);
  return b.join("; ");
}

function propertyTable(props: Record<string, Node>, required: string[], id?: string): string {
  const rows = Object.entries(props).map(([k, n]) => `<tr><th scope="row"><code>${esc(k)}</code>${required.includes(k) ? ' <span class="req">required</span>' : ""}</th><td>${typeOf(n)}${boundsOf(n) ? `<span class="bounds">${esc(boundsOf(n))}</span>` : ""}</td><td>${inline(n.description ?? n.title ?? "")}</td></tr>`).join("");
  return `<div class="tablewrap"${id ? ` id="${id}"` : ""}><table class="fields"><thead><tr><th>Field</th><th>Value</th><th>Meaning</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function enumTable(n: Node): string {
  const opts = (n.oneOf ?? n.anyOf ?? []) as Node[];
  const rows = opts.filter((o) => o.const !== undefined).map((o) => `<tr><td><code>${esc(String(o.const))}</code></td><td>${inline(o.description ?? "")}${o.$comment ? ` <span class="bounds">${esc(String(o.$comment))}</span>` : ""}</td></tr>`).join("");
  return `<div class="tablewrap"><table class="fields enum"><thead><tr><th>Value</th><th>Meaning</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function fieldReference(schema: Node): { html: string; rules: string[]; notes: string } {
  const defs = (schema.$defs ?? {}) as Record<string, Node>;
  const objects = Object.entries(defs).filter(([, n]) => n.type === "object" && n.properties);
  const enums = Object.entries(defs).filter(([, n]) => (n.oneOf ?? n.anyOf ?? []).length && (n.oneOf ?? n.anyOf).every((o: Node) => o.const !== undefined));
  const others = Object.entries(defs).filter(([k]) => !objects.some(([o]) => o === k) && !enums.some(([e]) => e === k));
  const html = `<h3 id="the-model-object">The model object</h3>
<p class="prose">${inline(schema.description?.split("\n")[0] ?? "")}</p>
${propertyTable(schema.properties, schema.required ?? [])}
<h3 id="objects">Objects inside the model</h3>
${objects.map(([k, n]) => `<h4 id="def-${esc(k)}"><code>${esc(k)}</code></h4><p class="prose">${inline(n.description ?? n.title ?? "")}</p>${propertyTable(n.properties, n.required ?? [])}`).join("\n")}
<h3 id="values">Values and built-in tables</h3>
${enums.map(([k, n]) => `<details class="enumdef" id="def-${esc(k)}"><summary><code>${esc(k)}</code>: ${esc(n.title ?? "")}</summary>${n.description && n.description !== n.title ? `<p class="prose">${inline(n.description)}</p>` : ""}${enumTable(n)}</details>`).join("\n")}
<h3 id="shapes">Shared shapes</h3>
<dl class="facts">${others.map(([k, n]) => `<div id="def-${esc(k)}"><dt><code>${esc(k)}</code></dt><dd>${inline(n.description ?? n.title ?? "")} <span class="bounds">${typeOf(n)}${boundsOf(n) ? `; ${esc(boundsOf(n))}` : ""}${n.pattern ? `; pattern <code>${esc(n.pattern)}</code>` : ""}</span></dd></div>`).join("")}</dl>`;
  // The rules only validate() and the encoder check: the "- name: text" lines of the schema's description.
  const desc = String(schema.description ?? "");
  const rules = [...desc.matchAll(/^- ([a-z-]+): (.+)$/gm)].map((m) => `<b>${esc(m[1]!)}</b>: ${inline(m[2]!)}`);
  const after = desc.split("\n").filter((l) => !l.startsWith("- ") && l.trim()).slice(2).join(" ");
  return { html, rules, notes: inline(after) };
}

/** The conventions in model.d.ts's opening comment, as list items. */
export function conventions(types: string): string[] {
  const head = /\/\*\*([\s\S]*?)\*\//.exec(types)?.[1] ?? "";
  const lines = head.split("\n").map((l) => l.replace(/^\s*\* ?/, ""));
  const i = lines.findIndex((l) => /^Conventions/.test(l));
  if (i < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) {
    if (/^- /.test(l)) out.push(l.slice(2));
    else if (/^\s{2,}\S/.test(l) && out.length) out[out.length - 1] += " " + l.trim();
    else if (!l.trim() && out.length) break;
  }
  return out.map(inline);
}

/* ---------------- the page ---------------- */

export function inputModelPage(): string {
  const types = readFileSync(MODEL_FILES.types, "utf8");
  const schema = JSON.parse(readFileSync(MODEL_FILES.schema, "utf8"));
  const teaching = readFileSync(MODEL_FILES.teaching, "utf8");
  const ref = fieldReference(schema);
  // The teaching notes, rendered, with their links pointed at this site's copies.
  let notes = existsSync(MODEL_FILES.teachingNotes) ? Bun.markdown.html(readFileSync(MODEL_FILES.teachingNotes, "utf8")) : "";
  notes = notes.replace(/<h1>[\s\S]*?<\/h1>/, "")
    .replace(/href="minimal-teaching\.model\.json"/g, 'href="../examples/minimal-teaching.model.json"')
    .replace(/href="\.\.\/model\.d\.ts"/g, 'href="../model.d.ts.txt"').replace(/href="\.\.\/model\.schema\.json"/g, 'href="../model.schema.json"')
    .replace(/href="\.\.\/MODEL\.md#[^"]*"/g, 'href="#field-reference"')
    .replace(/<table>/g, '<div class="tablewrap"><table>').replace(/<\/table>/g, "</table></div>");
  const conv = conventions(types);
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../../reference/">Reference</a></li><li><a href="../">cycle-year codec</a></li><li aria-current="page">Input model</li></ol></nav>
<div class="pagehead"><h1>Input model</h1>
<p class="lede">The JSON an app writes to make a cycle-year card: the facts, one value per day for each series, and nothing about bytes or FHIR.</p>
<p>The TypeScript definition below is normative. The JSON Schema is derived from it; where they differ, the TypeScript and the codec's own validation win.</p>
<ul class="downloads">
<li><a class="button primary" href="../model.d.ts" download>model.d.ts</a> <span class="note">the normative definition, TypeScript (<a href="../model.d.ts.txt">view as text</a>)</span></li>
<li><a class="button" href="../model.schema.json">model.schema.json</a> <span class="note">JSON Schema 2020-12, derived; <code>$id</code> ${esc(schema.$id)}</span></li>
<li><a class="button" href="../examples/minimal-teaching.model.json">minimal-teaching.model.json</a> <span class="note">the smallest useful model, explained below</span></li>
</ul>
<p class="note">One model per sample record is in <a href="../../../reference/#sample-files">the sample files</a>, beside its card and its FHIR Bundle.</p></div>
<div class="doc has-toc">
${tocHtml([
  ["smallest", "The smallest valid model"], ["conventions", "Not recorded, explicit negatives, concepts"], ["typescript", "The definition, in TypeScript (normative)"],
  ["field-reference", "Field reference"], ["the-model-object", "The model object", 3], ["objects", "Objects inside the model", 3], ["values", "Values and built-in tables", 3], ["shapes", "Shared shapes", 3],
  ["rules", "Rules a schema cannot express"],
].map(([id, text, level]) => ({ id: id as string, text: text as string, html: esc(text as string), level: (level as number | undefined) ?? 2 })))}
<div class="doc-body">
<section id="smallest"><h2>The smallest valid model</h2>
<pre tabindex="0"><code>${esc(teaching)}</code></pre>
${notes}</section>

<section id="conventions"><h2>Not recorded, explicit negatives, concepts</h2>
<ul class="dense prose">${conv.map((c) => `<li>${c}</li>`).join("")}</ul>
<p class="prose">Custom series carry what has no built-in slot, one value per day in one of four shapes: ${["CustomBooleanSeries", "CustomCodedSeries", "CustomQuantitySeries", "CustomComponentsSeries"].filter((k) => schema.$defs?.[k]).map(defLink).join(", ")}.${schema.$defs?.CustomComponentsSeries ? ` A series with components is a reading of several values taken together, such as blood pressure: each day is either not recorded or one entry per component (${["CustomBooleanComponent", "CustomCodedComponent", "CustomQuantityComponent"].filter((k) => schema.$defs?.[k]).map(defLink).join(", ")}), where null means that component was not recorded. A custom series may use an R4 vital-sign code; its Observations then carry the vital-signs category. The <a href="../../../reference/#sample-files">vitals-follow-up sample</a> has blood pressure, heart rate and body weight.` : ""}</p>
<p class="prose">A day of a series is normally one value (for symptoms and medications, a set of items). A day with times of day, with more than one entry of a single-valued series, or with an item that repeats is written instead as an array of entries, each <code>{"value": …, "time": …}</code> with the time optional: pain in the morning and the evening, two blood pressure readings, spotting then flow. ${schema.$defs?.TimeOfDay ? defLink("TimeOfDay") : "<code>TimeOfDay</code>"} is a local time with its UTC offset ("07:10-05:00", or with seconds "07:10:42-05:00"); screening answers and procedures inside the window carry their own <code>time</code>. A card without times or repeated entries pays almost nothing for them. The <a href="../../../reference/#sample-files">timestamped and bp-twice-daily samples</a> have times of day and several entries a day.</p>
<p class="prose">In FHIR, a model is exactly what the <a href="../../../reference/profiles/">${PAGE_NAMES.profiles}</a> allow: a Bundle that conforms to them lifts into the model with nothing lost.</p></section>

<section id="typescript"><h2>The definition, in TypeScript (normative)</h2>
<p class="prose">The whole file, ${types.split("\n").length} lines. <a href="../model.d.ts" download>Download model.d.ts</a>.</p>
<pre tabindex="0" class="ts"><code>${highlightTs(types)}</code></pre></section>

<section id="field-reference"><h2>Field reference</h2>
<p class="note prose">Generated from model.schema.json: each field's title, description, values and bounds.</p>
<div>${ref.html}</div></section>

<section id="rules"><h2>Rules a schema cannot express</h2>
<p class="prose">A model that satisfies the schema can still be refused. The codec's encoder, like <code>validate()</code> in model.ts, also checks:</p>
<ul class="dense prose">${ref.rules.map((r) => `<li>${r}</li>`).join("")}</ul>
${ref.notes ? `<p class="prose note">${ref.notes}</p>` : ""}</section>
</div></div>`;
  return page({ title: "Input model: cycle-year codec", description: "The cycle-year input model: the normative TypeScript definition, the derived JSON Schema, the smallest valid model and a field reference.", current: "reference", root: "../../../", body, mainClass: "docpage modelpage" })
    .replace("</body>", `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`);
}
