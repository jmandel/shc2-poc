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

function inventoryDiagram(): string {
  return `<style>
.inv-panel{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:12px;padding:.9rem;margin:.75rem 0 1.25rem;overflow-x:auto}
.inv-panel svg{display:block;margin:0 auto;max-width:100%;height:auto}
</style>
<div class="inv-panel">
<svg viewBox="0 0 1040 536" width="1040" height="536" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="inv-title inv-desc" font-family="Inter, system-ui, -apple-system, sans-serif">
  <title id="inv-title">CycleYear input model inventory</title>
  <desc id="inv-desc">Overview of the five parts of a CycleYear JSON object: card frame and metadata, whole-record context and history, daily tracking series, custom series extensibility, and per-day entries, times and absence rules.</desc>

  <!-- 1. Card frame & metadata -->
  <rect x="8" y="8" width="1024" height="100" rx="11" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5"/>
  <text x="22" y="29" font-size="11.5" font-weight="700" fill="#334155" letter-spacing="0.04em">1. CARD FRAME &amp; METADATA (TOP-LEVEL)</text>

  <rect x="20" y="39" width="244" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="32" y="57" font-size="11.5" font-weight="700" fill="#0f172a">Window &amp; reduced flag</text>
  <text x="32" y="73" font-size="10.5" fill="#475569">start (YYYY-MM-DD) &bull; days (1..400)</text>
  <text x="32" y="88" font-size="10.5" fill="#475569">reduced: true &rarr; Bundle SUBSETTED tag</text>

  <rect x="274" y="39" width="242" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="286" y="57" font-size="11.5" font-weight="700" fill="#0f172a">patient (optional)</text>
  <text x="286" y="73" font-size="10.5" fill="#475569">family &bull; given (&le;3) &bull; birthDate</text>
  <text x="286" y="88" font-size="10.5" fill="#475569">Omitted &rarr; identity-free Patient id "0"</text>

  <rect x="526" y="39" width="236" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="538" y="57" font-size="11.5" font-weight="700" fill="#0f172a">source (optional)</text>
  <text x="538" y="73" font-size="10.5" fill="#475569">name &bull; version (exporting app /</text>
  <text x="538" y="88" font-size="10.5" fill="#475569">wearable Device referenced by facts)</text>

  <rect x="772" y="39" width="248" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="784" y="57" font-size="11.5" font-weight="700" fill="#0f172a">labels (optional)</text>
  <text x="784" y="73" font-size="10.5" fill="#475569">Map of ConceptKey &rarr; display text</text>
  <text x="784" y="88" font-size="10.5" fill="#475569">for non-standard / app-specific codes</text>

  <!-- 2. Whole-record context & history -->
  <rect x="8" y="120" width="356" height="252" rx="11" fill="#f0fdfa" stroke="#0d9488" stroke-width="1.6"/>
  <text x="22" y="142" font-size="11.5" font-weight="700" fill="#0f766e" letter-spacing="0.04em">2. WHOLE-RECORD CONTEXT &amp; HISTORY</text>

  <rect x="20" y="152" width="332" height="38" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="168" font-size="11" font-weight="700" fill="#115e59">conditions[]</text>
  <text x="108" y="168" font-size="10.5" fill="#334155">15 built-ins + escapes</text>
  <text x="30" y="183" font-size="10" fill="#475569">code, optional status (active/resolved), onset date</text>

  <rect x="20" y="196" width="332" height="38" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="212" font-size="11" font-weight="700" fill="#115e59">intervals[]</text>
  <text x="108" y="212" font-size="10.5" fill="#334155">multi-day states (start..end)</text>
  <text x="30" y="227" font-size="10" fill="#475569">contraception, pregnant, breastfeeding, or {code, value}</text>

  <rect x="20" y="240" width="332" height="38" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="256" font-size="11" font-weight="700" fill="#115e59">procedures[]</text>
  <text x="108" y="256" font-size="10.5" fill="#334155">13 built-ins + escapes</text>
  <text x="30" y="271" font-size="10" fill="#475569">partial date before window; full date + optional time inside</text>

  <rect x="20" y="284" width="332" height="38" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="300" font-size="11" font-weight="700" fill="#115e59">answers[]</text>
  <text x="108" y="300" font-size="10.5" fill="#334155">7 LOINC screening questions</text>
  <text x="30" y="315" font-size="10" fill="#475569">menarche, usual cycle length, missed periods, + optional time</text>

  <rect x="20" y="328" width="332" height="34" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="344" font-size="11" font-weight="700" fill="#115e59">coverage[]</text>
  <text x="108" y="344" font-size="10.5" fill="#334155">logging-completeness statements</text>
  <text x="30" y="357" font-size="10" fill="#475569">complete / incomplete / unsure over a span, per series or all</text>

  <!-- 3. Daily tracking series -->
  <rect x="378" y="120" width="654" height="252" rx="11" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="392" y="142" font-size="11.5" font-weight="700" fill="#1d4ed8" letter-spacing="0.04em">3. BUILT-IN DAILY SERIES (ARRAYS INDEXED BY DAY 0..days-1)</text>

  <!-- 3a. Menstruation & pain -->
  <rect x="390" y="152" width="630" height="66" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="170" font-size="11" font-weight="700" fill="#1e3a8a">Menstruation &amp; pain</text>
  <text x="402" y="187" font-size="10.5" fill="#334155"><tspan font-weight="700">bleeding</tspan>: yes/no + flow (spotting / light / moderate / heavy) + explicit no-bleeding / flow-none</text>
  <text x="402" y="205" font-size="10.5" fill="#334155"><tspan font-weight="700">volume</tspan>: 0..500 mL (cup) &nbsp;&bull;&nbsp; <tspan font-weight="700">pain</tspan>: 0..10 score &nbsp;&bull;&nbsp; <tspan font-weight="700">symptoms</tspan>: set of 35 built-ins + escapes</text>

  <!-- 3b. Fertility & temperature -->
  <rect x="390" y="226" width="630" height="72" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="244" font-size="11" font-weight="700" fill="#1e3a8a">Fertility &amp; temperature</text>
  <text x="402" y="261" font-size="10.5" fill="#334155"><tspan font-weight="700">bbt</tspan>: basal-body-temperature in 0.01 &deg;C / &deg;F (distinct from LOINC 8310-5 fever) + optional excluded / excludeReason</text>
  <text x="402" y="277" font-size="10.5" fill="#334155"><tspan font-weight="700">skinTemp</tspan>: wearable deviation or absolute (0.01 &deg;C / &deg;F) + optional excluded / excludeReason</text>
  <text x="402" y="292" font-size="10.5" fill="#334155"><tspan font-weight="700">mucus</tspan> &bull; <tspan font-weight="700">ovulationTest</tspan> &bull; <tspan font-weight="700">progesteroneTest</tspan> &bull; <tspan font-weight="700">pregnancyTest</tspan> &bull; <tspan font-weight="700">sex</tspan> (built-in levels + escapes)</text>

  <!-- 3c. Wellbeing & medications -->
  <rect x="390" y="306" width="630" height="56" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="324" font-size="11" font-weight="700" fill="#1e3a8a">Wellbeing &amp; medications</text>
  <text x="402" y="340" font-size="10.5" fill="#334155"><tspan font-weight="700">mood</tspan> (7-pt) &bull; <tspan font-weight="700">energy</tspan> (4-pt) &bull; <tspan font-weight="700">sleep</tspan> (0..1440 min) &bull; <tspan font-weight="700">pill</tspan> (taken / missed)</text>
  <text x="402" y="355" font-size="10.5" fill="#334155"><tspan font-weight="700">medications</tspan>: 7 built-ins + RxNorm/SNOMED escapes, taken / not-taken, optional exact dose {value, scale, unit}</text>

  <!-- 4. Custom series & extensibility -->
  <rect x="8" y="384" width="510" height="144" rx="11" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.6"/>
  <text x="22" y="406" font-size="11.5" font-weight="700" fill="#6d28d9" letter-spacing="0.04em">4. EXTENSIBILITY: custom[] (UP TO 32 SERIES) &amp; ESCAPES</text>

  <rect x="20" y="416" width="486" height="100" rx="7" fill="#ffffff" stroke="#ddd6fe"/>
  <text x="32" y="435" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Four shapes:</tspan> boolean, coded (set), quantity (UCUM, scale 0..6), or components (&le;16)</text>
  <text x="32" y="454" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">R4 vital signs:</tspan> BP (85354-9), HR (8867-4), weight (29463-7), fever (8310-5)</text>
  <text x="42" y="469" font-size="10" fill="#475569">automatically emit FHIR vital-signs category and enforce R4 profile units</text>
  <text x="32" y="488" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">ConceptKey escapes:</tspan> bare SNOMED CT id or "system|code" in any coded slot</text>
  <text x="32" y="506" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Built-ins are compact:</tspan> custom &amp; escape codes are declared once, then referenced</text>

  <!-- 5. Per-day entries, times & absence -->
  <rect x="532" y="384" width="500" height="144" rx="11" fill="#fffbeb" stroke="#d97706" stroke-width="1.6"/>
  <text x="546" y="406" font-size="11.5" font-weight="700" fill="#b45309" letter-spacing="0.04em">5. ENTRIES, TIMES OF DAY &amp; ABSENCE RULES</text>

  <rect x="544" y="416" width="476" height="100" rx="7" fill="#ffffff" stroke="#fde68a"/>
  <text x="556" y="435" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Three-way absence:</tspan> null = not recorded (never "no"); explicit negatives</text>
  <text x="566" y="450" font-size="10" fill="#475569">record "no" (no-bleeding, pain 0, not-taken); coverage[] records completeness</text>
  <text x="556" y="469" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Multiple entries &amp; times:</tspan> any day holds a plain value or [{value, time?}, ...]</text>
  <text x="566" y="484" font-size="10" fill="#475569">with TimeOfDay "HH:MM[:SS]&plusmn;HH:MM"; repeats &amp; disagreements stay verbatim</text>
  <text x="556" y="505" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Canonical normalization:</tspan> same facts in any order &rArr; identical card bytes</text>
</svg>
</div>`;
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
<li><a class="button" href="../../../reference/#sample-files">18 sample models</a> <span class="note">realistic full-year JSON examples, beside their cards and FHIR Bundles</span></li>
</ul></div>
<div class="doc has-toc">
${tocHtml([
  ["inventory", "Inventory: what a model carries"], ["conventions", "Not recorded, explicit negatives, concepts"], ["field-reference", "Field reference"],
  ["the-model-object", "The model object", 3], ["objects", "Objects inside the model", 3], ["values", "Values and built-in tables", 3], ["shapes", "Shared shapes", 3],
  ["typescript", "The definition, in TypeScript (normative)"], ["rules", "Rules a schema cannot express"], ["smallest", "Minimal teaching example"],
].map(([id, text, level]) => ({ id: id as string, text: text as string, html: esc(text as string), level: (level as number | undefined) ?? 2 })))}
<div class="doc-body">
<section id="inventory"><h2>Inventory: what a model carries</h2>
<p class="prose">Every cycle-year card encodes one normalized <code>CycleYear</code> JSON object covering up to 400 days. Only <code>start</code> and <code>days</code> are required; every other section is optional and takes near-zero space when unused.</p>
${inventoryDiagram()}
<p class="prose note">To see how the input model connects to lifting, omission-only planning, the codec and the QR code, see <a href="../../../reference/architecture/">Architecture &amp; data flow</a>. For realistic examples covering medication doses, temperature exclusions, blood pressure and custom vocabularies, browse the <a href="../../../reference/#sample-files">18 sample records</a>.</p></section>

<section id="conventions"><h2>Not recorded, explicit negatives, concepts</h2>
<ul class="dense prose">${conv.map((c) => `<li>${c}</li>`).join("")}</ul>
<p class="prose">Custom series carry what has no built-in slot, one value per day in one of four shapes: ${["CustomBooleanSeries", "CustomCodedSeries", "CustomQuantitySeries", "CustomComponentsSeries"].filter((k) => schema.$defs?.[k]).map(defLink).join(", ")}.${schema.$defs?.CustomComponentsSeries ? ` A series with components is a reading of several values taken together, such as blood pressure: each day is either not recorded or one entry per component (${["CustomBooleanComponent", "CustomCodedComponent", "CustomQuantityComponent"].filter((k) => schema.$defs?.[k]).map(defLink).join(", ")}), where null means that component was not recorded. A custom series may use an R4 vital-sign code; its Observations then carry the vital-signs category. The <a href="../../../reference/#sample-files">vitals-follow-up sample</a> has blood pressure, heart rate and body weight.` : ""}</p>
<p class="prose">A day of a series is normally one value (for symptoms and medications, a set of items). A day with times of day, with more than one entry of a single-valued series, or with an item that repeats is written instead as an array of entries, each <code>{"value": …, "time": …}</code> with the time optional: pain in the morning and the evening, two blood pressure readings, spotting then flow. ${schema.$defs?.TimeOfDay ? defLink("TimeOfDay") : "<code>TimeOfDay</code>"} is a local time with its UTC offset ("07:10-05:00", or with seconds "07:10:42-05:00"); screening answers and procedures inside the window carry their own <code>time</code>. A card without times or repeated entries pays almost nothing for them. The <a href="../../../reference/#sample-files">timestamped and bp-twice-daily samples</a> have times of day and several entries a day.</p>
<p class="prose">In FHIR, a model is exactly what the <a href="../../../reference/profiles/">${PAGE_NAMES.profiles}</a> allow: a Bundle that conforms to them lifts into the model with nothing lost.</p></section>

<section id="field-reference"><h2>Field reference</h2>
<p class="note prose">Generated from model.schema.json: each field's title, description, values and bounds.</p>
<div>${ref.html}</div></section>

<section id="typescript"><h2>The definition, in TypeScript (normative)</h2>
<p class="prose">The whole file, ${types.split("\n").length} lines. <a href="../model.d.ts" download>Download model.d.ts</a>.</p>
<pre tabindex="0" class="ts"><code>${highlightTs(types)}</code></pre></section>

<section id="rules"><h2>Rules a schema cannot express</h2>
<p class="prose">A model that satisfies the schema can still be refused. The codec's encoder, like <code>validate()</code> in model.ts, also checks:</p>
<ul class="dense prose">${ref.rules.map((r) => `<li>${r}</li>`).join("")}</ul>
${ref.notes ? `<p class="prose note">${ref.notes}</p>` : ""}</section>

<section id="smallest"><h2>Minimal teaching example</h2>
<p class="prose">For a stripped-down starter payload (<a href="../examples/minimal-teaching.model.json"><code>minimal-teaching.model.json</code></a>, three months of bleeding days and nothing else):</p>
<details><summary>Show minimal-teaching.model.json and line-by-line notes</summary>
<pre tabindex="0"><code>${esc(teaching)}</code></pre>
${notes}</details></section>
</div></div>`;
  return page({ title: "Input model: cycle-year codec", description: "The cycle-year input model: an inventory diagram of what a model carries, the normative TypeScript definition, the derived JSON Schema and a field reference.", current: "reference", root: "../../../", body, mainClass: "docpage modelpage" })
    .replace("</body>", `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`);
}
