// The "Input model" page (codecs/cycle-year/input-model/), generated at build time from:
//   codecs/cycle-year/model.d.ts           the normative TypeScript definition
//   codecs/cycle-year/model.schema.json    derived JSON Schema 2020-12
//   codecs/cycle-year/examples/            sample models and teaching example
//
// Structured as clear, mobile-first reference documentation: leads with an inventory diagram
// of what a CycleYear object carries, groups fields by clinical role, keeps types human-readable,
// and tucks large code lists and raw TypeScript inside clean disclosures.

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
export const modelFilesPresent = () =>
  existsSync(MODEL_FILES.types) && existsSync(MODEL_FILES.schema) && existsSync(MODEL_FILES.teaching);

/* ---------------- TypeScript syntax highlighting ---------------- */

const KEYWORDS = /\b(export|interface|type|readonly|extends|null|string|number|boolean)\b/g;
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

/* ---------------- schema helpers ---------------- */

type Node = Record<string, any>;
const defName = (ref: string) => ref.replace(/^#\/\$defs\//, "");
const defLink = (name: string) => `<a href="#def-${esc(name)}"><code>${esc(name)}</code></a>`;
const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

/** Human-friendly display of a schema property type (never dumps giant enum lists inline). */
function typeOf(n: Node | undefined): string {
  if (!n) return "any";
  if (n.$ref) return defLink(defName(n.$ref));
  if (n.const !== undefined) return `<code>${esc(JSON.stringify(n.const))}</code>`;
  if (n.enum) {
    if (n.enum.length <= 4) return n.enum.map((v: unknown) => `<code>${esc(JSON.stringify(v))}</code>`).join(" · ");
    return `${n.enum.length} allowed values`;
  }
  if (n.allOf) {
    const pos = (n.allOf as Node[])
      .filter((x) => !x.not && (x.$ref || x.type || x.anyOf || x.oneOf || x.enum || x.const !== undefined))
      .map(typeOf);
    const neg = (n.allOf as Node[]).filter((x) => x.not).map((x) => typeOf(x.not));
    return `${pos.join(" and ") || "any"}${neg.length ? ` (excluding ${neg.join(", ")})` : ""}`;
  }
  for (const k of ["anyOf", "oneOf"]) {
    if (n[k]) {
      const alts = (n[k] as Node[]).filter((x) => x.type !== "null");
      if (alts.length && alts.every((x) => x.const !== undefined)) return `${alts.length} defined values`;
      // Detect per-day Entry wrapper: one branch is plain T, the other is array of {value: T, time?}
      const entryArr = alts.find((x) => x.type === "array" && x.items?.properties?.value);
      const plain = alts.find((x) => x !== entryArr);
      if (entryArr && plain) return `${typeOf(plain)} <span class="m-sub">(or timed entries)</span>`;
      return alts.map(typeOf).join(" or ");
    }
  }
  const types: string[] = Array.isArray(n.type) ? n.type : n.type ? [n.type] : [];
  const nonNull = types.filter((t) => t !== "null");
  let t = nonNull.join(" or ") || "any";
  if (nonNull.includes("array")) {
    const it = n.items as Node | undefined;
    // Per-day array (has maxItems 400 or nullable day slots)
    const dayAlts = (it?.anyOf ?? it?.oneOf) as Node[] | undefined;
    const nullableDay = dayAlts?.some((x) => x.type === "null");
    if (nullableDay && dayAlts) {
      const nonNullAlts = dayAlts.filter((x) => x.type !== "null");
      const entryArr = nonNullAlts.find((x) => x.type === "array" && x.items?.properties?.value);
      const plain = nonNullAlts.find((x) => x !== entryArr);
      // Component reading: array of nullable component values (plain reading or [{value: reading, time?}])
      if (nonNullAlts.some((x) => x.type === "array" && x.items?.anyOf?.some((y: Node) => y.type === "null"))) {
        return `Per-day reading <span class="m-sub">(one value or null per component)</span>`;
      }
      if (entryArr && plain) return `Per-day ${typeOf(plain)}`;
      // DaySet: array of items or entry objects
      if (nonNullAlts.length === 1 && nonNullAlts[0]?.type === "array") {
        const setItem = nonNullAlts[0].items;
        const setAlts = (setItem?.anyOf ?? setItem?.oneOf) as Node[] | undefined;
        const setPlain = setAlts?.find((x) => !x.properties?.value);
        return `Per-day list of ${typeOf(setPlain ?? setItem)}`;
      }
      return `Per-day ${nonNullAlts.map(typeOf).join(" or ")}`;
    }
    if (it?.$ref) return `Array of ${defLink(defName(it.$ref))}`;
    if (it?.anyOf || it?.oneOf) {
      const alts = ((it.anyOf ?? it.oneOf) as Node[]).filter((x) => x.type !== "null");
      return `Array of ${alts.map(typeOf).join(" | ")}`;
    }
    return `Array of ${typeOf(it)}`;
  }
  if (nonNull.includes("object") && n.additionalProperties && typeof n.additionalProperties === "object") {
    return `Map: ${defLink("ConceptKey")} &rarr; ${typeOf(n.additionalProperties)}`;
  }
  return t;
}

function boundsOf(n: Node): string {
  const b: string[] = [];
  if (n.minimum !== undefined || n.maximum !== undefined) b.push(`${n.minimum ?? "…"}–${n.maximum ?? "…"}`);
  if (n.maxLength !== undefined) b.push(`≤ ${n.maxLength} chars`);
  if (n.maxItems !== undefined && n.maxItems !== 400) b.push(`≤ ${n.maxItems} items`);
  // Look inside per-day nullable item for numeric bounds (e.g. pain 0-10, volume 0-500, sleep 0-1440)
  const dayAlts = (n.items?.anyOf ?? n.items?.oneOf) as Node[] | undefined;
  const numAlt = dayAlts?.find((x) => x.type === "integer" && (x.minimum !== undefined || x.maximum !== undefined));
  if (numAlt) b.push(`${numAlt.minimum ?? "…"}–${numAlt.maximum ?? "…"} per day`);
  return b.join(" · ");
}

/** Shorten full canonical concept keys into crisp readable labels for code-list tables. */
function splitConceptKey(key: string): { system: string; code: string } {
  if (/^\d+$/.test(key)) return { system: "SNOMED CT", code: key };
  const i = key.indexOf("|");
  if (i < 0) return { system: "Built-in", code: key };
  const sys = key.slice(0, i);
  const code = key.slice(i + 1);
  if (sys === "http://loinc.org") return { system: "LOINC", code };
  if (sys === "http://snomed.info/sct") return { system: "SNOMED CT", code };
  if (sys === "https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year") return { system: "cycle-year", code };
  if (sys === "http://unitsofmeasure.org") return { system: "UCUM", code };
  return { system: sys.replace(/^https?:\/\//, ""), code };
}

/* ---------------- field & table renderers ---------------- */

function fieldCards(props: Record<string, Node>, keys: string[], required: string[]): string {
  const rows = keys
    .filter((k) => props[k])
    .map((k) => {
      const n = props[k]!;
      const req = required.includes(k) ? `<span class="m-badge req">required</span>` : "";
      const bounds = boundsOf(n);
      return `<div class="m-field">
  <div class="m-field-head">
    <code class="m-field-name">${esc(k)}</code>${req}
    <span class="m-field-type">${typeOf(n)}</span>
    ${bounds ? `<span class="m-bounds">${esc(bounds)}</span>` : ""}
  </div>
  <p class="m-field-desc">${inline(n.description ?? n.title ?? "")}</p>
</div>`;
    })
    .join("\n");
  return `<div class="m-fields">${rows}</div>`;
}

function objectCard(name: string, n: Node): string {
  const req = (n.required ?? []) as string[];
  const props = (n.properties ?? {}) as Record<string, Node>;
  const keys = Object.keys(props);
  return `<article class="m-obj" id="def-${esc(name)}">
  <header class="m-obj-head">
    <h4><code>${esc(name)}</code></h4>
    <span class="m-obj-count">${keys.length} ${keys.length === 1 ? "field" : "fields"}</span>
  </header>
  ${n.description ? `<p class="m-obj-desc">${inline(n.description)}</p>` : ""}
  ${fieldCards(props, keys, req)}
</article>`;
}

function constListDisclosure(name: string, n: Node): string {
  const opts = ((n.oneOf ?? n.anyOf ?? []) as Node[]).filter((o) => o.const !== undefined);
  const rows = opts
    .map((o) => {
      const codeComment = o.$comment ? ` <span class="m-code-note">${esc(String(o.$comment))}</span>` : "";
      return `<tr><td><code>${esc(String(o.const))}</code></td><td>${inline(o.description ?? "")}${codeComment}</td></tr>`;
    })
    .join("");
  return `<details class="m-disclosure" id="def-${esc(name)}">
  <summary><code>${esc(name)}</code> <span class="m-sum-title">${esc(n.title ?? "")}</span> <span class="m-pill">${opts.length} values</span></summary>
  <div class="m-disc-body">
    ${n.description && n.description !== n.title ? `<p class="prose">${inline(n.description)}</p>` : ""}
    <div class="tablewrap"><table class="m-vtable"><thead><tr><th>Value</th><th>Meaning</th></tr></thead><tbody>${rows}</tbody></table></div>
  </div>
</details>`;
}

function codeSetDisclosure(name: string, n: Node): string {
  const vals = (n.enum ?? []) as string[];
  // Group cleanly by code system so long canonical URIs are stated ONCE per group, never repeated 30 times
  const groups = new Map<string, string[]>();
  for (const v of vals) {
    const { system, code } = splitConceptKey(String(v));
    const list = groups.get(system) ?? [];
    list.push(code);
    groups.set(system, list);
  }
  const sysFull: Record<string, string> = {
    LOINC: "http://loinc.org",
    "SNOMED CT": "http://snomed.info/sct",
    "cycle-year": "https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year",
    UCUM: "http://unitsofmeasure.org",
  };
  const body = [...groups.entries()]
    .map(([sys, codes]) => {
      const uri = sysFull[sys] ? ` <span class="m-sys-uri">${esc(sysFull[sys])}</span>` : "";
      const pills = codes.map((c) => `<code>${esc(c)}</code>`).join(" ");
      return `<div class="m-code-group"><h5>${esc(sys)} (${codes.length})${uri}</h5><div class="m-code-grid">${pills}</div></div>`;
    })
    .join("");
  return `<details class="m-disclosure" id="def-${esc(name)}">
  <summary><code>${esc(name)}</code> <span class="m-sum-title">${esc(n.title ?? "")}</span> <span class="m-pill">${vals.length} codes</span></summary>
  <div class="m-disc-body">
    ${n.description ? `<p class="prose">${inline(n.description)}</p>` : ""}
    ${body}
  </div>
</details>`;
}

/* ---------------- Inventory diagram (SVG) ---------------- */

function inventoryDiagram(): string {
  return `<div class="m-inv-wrap">
<svg viewBox="0 0 1040 536" width="1040" height="536" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="inv-title inv-desc" font-family="Inter, system-ui, -apple-system, sans-serif">
  <title id="inv-title">CycleYear input model inventory</title>
  <desc id="inv-desc">Visual inventory of the five sections of a CycleYear JSON object: card frame and metadata, whole-record context and history, built-in daily series, custom series extensibility, and per-day entries, times and absence rules.</desc>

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

  <rect x="390" y="152" width="630" height="66" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="170" font-size="11" font-weight="700" fill="#1e3a8a">Menstruation &amp; pain</text>
  <text x="402" y="187" font-size="10.5" fill="#334155"><tspan font-weight="700">bleeding</tspan>: yes/no + flow (spotting / light / moderate / heavy) + explicit no-bleeding / flow-none</text>
  <text x="402" y="205" font-size="10.5" fill="#334155"><tspan font-weight="700">volume</tspan>: 0..500 mL (cup) &nbsp;&bull;&nbsp; <tspan font-weight="700">pain</tspan>: 0..10 score &nbsp;&bull;&nbsp; <tspan font-weight="700">symptoms</tspan>: set of 35 built-ins + escapes</text>

  <rect x="390" y="226" width="630" height="72" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="244" font-size="11" font-weight="700" fill="#1e3a8a">Fertility &amp; temperature</text>
  <text x="402" y="261" font-size="10.5" fill="#334155"><tspan font-weight="700">bbt</tspan>: basal-body-temperature in 0.01 &deg;C / &deg;F (distinct from LOINC 8310-5 fever) + optional excluded / excludeReason</text>
  <text x="402" y="277" font-size="10.5" fill="#334155"><tspan font-weight="700">skinTemp</tspan>: wearable deviation or absolute (0.01 &deg;C / &deg;F) + optional excluded / excludeReason</text>
  <text x="402" y="292" font-size="10.5" fill="#334155"><tspan font-weight="700">mucus</tspan> &bull; <tspan font-weight="700">ovulationTest</tspan> &bull; <tspan font-weight="700">progesteroneTest</tspan> &bull; <tspan font-weight="700">pregnancyTest</tspan> &bull; <tspan font-weight="700">sex</tspan> (built-in levels + escapes)</text>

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

/* ---------------- page CSS (mobile-first, self-contained) ---------------- */

const PAGE_CSS = `<style>
.m-inv-wrap{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:12px;padding:.75rem;margin:.75rem 0 1.25rem;overflow-x:auto;-webkit-overflow-scrolling:touch}
.m-inv-wrap svg{display:block;margin:0 auto;width:100%;min-width:680px;height:auto}
.m-inv-hint{display:none;font-size:.82rem;color:var(--fg-2,#64748b);margin:.25rem 0 0}
@media (max-width:48rem){.m-inv-hint{display:block}}

.m-rules-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:.75rem;margin:1rem 0 1.5rem}
.m-rule-card{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:10px;padding:.85rem 1rem;border-top:3px solid #2563eb}
.m-rule-card.teal{border-top-color:#0d9488}.m-rule-card.purple{border-top-color:#7c3aed}.m-rule-card.amber{border-top-color:#d97706}
.m-rule-card h3{margin:0 0 .35rem;font-size:.95rem}.m-rule-card p{margin:0;font-size:.87rem;color:var(--fg-2,#475569);line-height:1.48}

.m-fields{border:1px solid var(--border,#cbd5e1);border-radius:10px;background:var(--surface,#fff);overflow:hidden;margin:.6rem 0 1.25rem}
.m-field{padding:.7rem .95rem;border-top:1px solid var(--border-subtle,#e2e8f0)}
.m-field:first-child{border-top:none}
.m-field-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .6rem;margin-bottom:.25rem}
.m-field-name{font-weight:700;font-size:.92rem;background:transparent;padding:0;color:var(--fg-1,#0f172a)}
.m-field-type{font-size:.84rem;color:var(--fg-2,#475569)}
.m-field-type code{font-size:.82rem}
.m-sub{color:var(--fg-2,#64748b);font-size:.8rem}
.m-badge.req{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;padding:.1rem .4rem;border-radius:4px;background:#dbeafe;color:#1e40af}
.m-bounds{font-size:.78rem;color:#0f766e;background:#f0fdfa;border:1px solid #99f6e4;border-radius:4px;padding:.05rem .4rem}
.m-field-desc{margin:0;font-size:.87rem;color:var(--fg-2,#475569);line-height:1.45}

.m-obj{margin:0 0 1.1rem}
.m-obj-head{display:flex;align-items:baseline;gap:.6rem;margin:0 0 .25rem}
.m-obj-head h4{margin:0;font-size:1rem}
.m-obj-count{font-size:.78rem;color:var(--fg-2,#64748b)}
.m-obj-desc{margin:0 0 .45rem;font-size:.88rem;color:var(--fg-2,#475569)}

details.m-disclosure{border:1px solid var(--border,#cbd5e1);border-radius:9px;background:var(--surface,#fff);margin:.55rem 0;overflow:hidden}
details.m-disclosure>summary{cursor:pointer;padding:.65rem .9rem;display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .55rem;font-size:.9rem;list-style:none}
details.m-disclosure>summary::-webkit-details-marker{display:none}
details.m-disclosure>summary::before{content:"▸";color:var(--fg-2,#64748b);font-size:.85rem;margin-right:.15rem}
details.m-disclosure[open]>summary::before{content:"▾"}
details.m-disclosure[open]>summary{border-bottom:1px solid var(--border-subtle,#e2e8f0);background:var(--bg-alt,#f8fafc)}
.m-sum-title{color:var(--fg-2,#475569);font-size:.85rem}
.m-pill{margin-left:auto;font-size:.75rem;color:var(--fg-2,#475569);background:var(--bg-alt,#f1f5f9);border:1px solid var(--border-subtle,#e2e8f0);border-radius:999px;padding:.08rem .5rem;white-space:nowrap}
.m-disc-body{padding:.75rem .9rem}

table.m-vtable{width:100%;border-collapse:collapse;font-size:.86rem}
table.m-vtable th,table.m-vtable td{padding:.4rem .6rem .4rem 0;border-bottom:1px solid var(--border-subtle,#e2e8f0);text-align:left;vertical-align:top}
table.m-vtable td:first-child{white-space:nowrap;width:1%;padding-right:1rem}
.m-code-note{display:block;font-size:.78rem;color:var(--fg-2,#64748b);margin-top:.1rem}

.m-code-group{margin:0 0 .9rem}.m-code-group:last-child{margin-bottom:0}
.m-code-group h5{margin:0 0 .4rem;font-size:.84rem;color:var(--fg-1,#0f172a);display:flex;flex-wrap:wrap;gap:.2rem .5rem;align-items:baseline}
.m-sys-uri{font-weight:400;font-size:.78rem;color:var(--fg-2,#64748b);word-break:break-all}
.m-code-grid{display:flex;flex-wrap:wrap;gap:.3rem .4rem}
.m-code-grid code{font-size:.8rem;padding:.12rem .4rem;border-radius:4px;background:var(--bg-alt,#f1f5f9);border:1px solid var(--border-subtle,#e2e8f0)}

.m-scalars{display:grid;gap:.65rem;margin:.75rem 0 1.25rem}
.m-scalar{border:1px solid var(--border,#cbd5e1);border-radius:9px;background:var(--surface,#fff);padding:.75rem .95rem}
.m-scalar-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .6rem;margin-bottom:.25rem}
.m-scalar-ex{font-size:.8rem;color:var(--fg-2,#475569)}
.m-scalar p{margin:0;font-size:.87rem;color:var(--fg-2,#475569);line-height:1.48}

.m-group-h{margin:1.5rem 0 .25rem;font-size:1.05rem}
.m-samples-strip{display:flex;flex-wrap:wrap;gap:.45rem;margin:.6rem 0 1rem}
.m-samples-strip a{font-size:.84rem;padding:.3rem .65rem;border:1px solid var(--border,#cbd5e1);border-radius:6px;text-decoration:none;background:var(--surface,#fff)}
.m-samples-strip a:hover{border-color:var(--brand,#2563eb)}
</style>`;

/* ---------------- the page ---------------- */

export function inputModelPage(): string {
  const types = readFileSync(MODEL_FILES.types, "utf8");
  const schema = JSON.parse(readFileSync(MODEL_FILES.schema, "utf8"));
  const teaching = readFileSync(MODEL_FILES.teaching, "utf8");
  const defs = (schema.$defs ?? {}) as Record<string, Node>;
  const props = (schema.properties ?? {}) as Record<string, Node>;
  const req = (schema.required ?? []) as string[];

  // Teaching notes for the optional starter disclosure at the bottom
  let notes = existsSync(MODEL_FILES.teachingNotes)
    ? Bun.markdown.html(readFileSync(MODEL_FILES.teachingNotes, "utf8"))
    : "";
  notes = notes
    .replace(/<h1>[\s\S]*?<\/h1>/, "")
    .replace(/href="minimal-teaching\.model\.json"/g, 'href="../examples/minimal-teaching.model.json"')
    .replace(/href="\.\.\/model\.d\.ts"/g, 'href="../model.d.ts.txt"')
    .replace(/href="\.\.\/model\.schema\.json"/g, 'href="../model.schema.json"')
    .replace(/href="\.\.\/MODEL\.md#[^"]*"/g, 'href="#fields"')
    .replace(/<table>/g, '<div class="tablewrap"><table>')
    .replace(/<\/table>/g, "</table></div>");

  // Group top-level fields by clinical role (matching the inventory diagram 1:1)
  const fieldGroups: { id: string; title: string; lead: string; keys: string[] }[] = [
    {
      id: "fields-frame",
      title: "Card frame & metadata",
      lead: "Only start and days are required. Patient identity, source device and custom labels are optional.",
      keys: ["start", "days", "reduced", "patient", "source", "labels"],
    },
    {
      id: "fields-context",
      title: "Whole-record context & history",
      lead: "Diagnoses, multi-day spans, procedures, screening questions and logging-completeness statements.",
      keys: ["conditions", "intervals", "procedures", "answers", "coverage"],
    },
    {
      id: "fields-daily",
      title: "Built-in daily series",
      lead: "Arrays indexed by day offset 0..days-1. Any day may be null (not recorded), a single value, or an array of {value, time?} entries.",
      keys: [
        "bleeding", "volume", "pain", "symptoms",
        "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex",
        "mood", "energy", "sleep", "pill", "medications",
      ],
    },
    {
      id: "fields-custom",
      title: "Custom series",
      lead: "Up to 32 extra per-day series (boolean, coded, UCUM quantity, or multi-component readings such as blood pressure).",
      keys: ["custom"],
    },
  ];
  // Catch any future schema property automatically so nothing can ever be silently dropped
  const listed = new Set(fieldGroups.flatMap((g) => g.keys));
  const extraProps = Object.keys(props).filter((k) => !listed.has(k));
  if (extraProps.length) fieldGroups.push({ id: "fields-other", title: "Other fields", lead: "", keys: extraProps });

  // Group object definitions by role
  const objectGroups: { title: string; names: string[] }[] = [
    {
      title: "Header & context objects",
      names: ["PatientInfo", "Source", "ConditionEntry", "Coverage", "BuiltinInterval", "CodedInterval", "BuiltinProcedure", "CodedProcedure", "Answer"],
    },
    {
      title: "Temperatures & medications",
      names: ["Bbt", "SkinTemp", "TempEntry", "MedEntry", "MedDose"],
    },
    {
      title: "Custom series & components",
      names: [
        "CustomBooleanSeries", "CustomCodedSeries", "CustomQuantitySeries", "CustomComponentsSeries",
        "CustomBooleanComponent", "CustomCodedComponent", "CustomQuantityComponent",
      ],
    },
  ];
  const allObjNames = Object.entries(defs)
    .filter(([, n]) => n.type === "object" && n.properties)
    .map(([k]) => k);
  const groupedObjs = new Set(objectGroups.flatMap((g) => g.names));
  const otherObjs = allObjNames.filter((k) => !groupedObjs.has(k));
  if (otherObjs.length) objectGroups.push({ title: "Other objects", names: otherObjs });

  // Partition vocabularies (const-lists with meanings) vs code-set enums (R4VitalSignCode, ReservedSeriesCode, IntervalReservedCode)
  const constLists = Object.entries(defs).filter(
    ([, n]) => (n.oneOf ?? n.anyOf ?? []).length && (n.oneOf ?? n.anyOf).every((o: Node) => o.const !== undefined),
  );
  const codeSets = Object.entries(defs).filter(([, n]) => Array.isArray(n.enum) && n.enum.length > 0);

  // Scalar formats with concrete examples (no regex noise)
  const scalarMeta: Record<string, string> = {
    ConceptKey: `Examples: <code>"25064002"</code> (SNOMED CT), <code>"http://loinc.org|8867-4"</code>, <code>"https://app.example/cs|cramp"</code>`,
    TimeOfDay: `Examples: <code>"07:15-05:00"</code>, <code>"22:00:42+00:00"</code> (local time + quarter-hour UTC offset; never <code>Z</code>)`,
    HistoryDate: `Examples: <code>"2021"</code>, <code>"2021-05"</code>, <code>"2026-03-14"</code> (partial dates allowed only before the window)`,
    DayIndex: `Integer <code>0</code>..<code>days - 1</code> offset from <code>start</code> (day <code>0</code> is <code>start</code>)`,
  };
  const scalars = ["ConceptKey", "TimeOfDay", "HistoryDate", "DayIndex"].filter((k) => defs[k]);

  // Cross-field rules from schema description
  const desc = String(schema.description ?? "");
  const rules = [...desc.matchAll(/^- ([a-z-]+): (.+)$/gm)].map((m) => `<b>${esc(m[1]!)}</b>: ${inline(m[2]!)}`);
  const after = desc.split("\n").filter((l) => !l.startsWith("- ") && l.trim()).slice(2).join(" ");

  const body = `${PAGE_CSS}
<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../../reference/">Reference</a></li><li><a href="../">cycle-year codec</a></li><li aria-current="page">Input model</li></ol></nav>

<div class="pagehead">
<h1>Input model</h1>
<p class="lede">The JSON an app writes to build a cycle-year card: plain clinical facts organized by day, with zero FHIR boilerplate.</p>
<p>The TypeScript types in <code>model.d.ts</code> are normative; <code>model.schema.json</code> is derived from them. Where the two differ, the TypeScript definition and the codec's validator win.</p>
<ul class="downloads">
<li><a class="button primary" href="../model.d.ts" download>model.d.ts</a> <span class="note">normative TypeScript (<a href="../model.d.ts.txt">view raw</a>)</span></li>
<li><a class="button" href="../model.schema.json">model.schema.json</a> <span class="note">derived JSON Schema 2020-12</span></li>
<li><a class="button" href="../../../reference/#sample-files">18 sample models</a> <span class="note">full-year JSON records with cards &amp; FHIR</span></li>
</ul>
</div>

<div class="doc has-toc">
${tocHtml([
  ["inventory", "Inventory: what a model carries"],
  ["conventions", "Core rules"],
  ["fields", "Top-level fields"],
  ["objects", "Object shapes"],
  ["values", "Built-in vocabularies & code lists"],
  ["scalars", "Formats & cross-field rules"],
  ["typescript", "Normative TypeScript & examples"],
].map(([id, text]) => ({ id: id!, text: text!, html: esc(text!), level: 2 })))}

<div class="doc-body">

<section id="inventory">
<h2>Inventory: what a model carries</h2>
<p class="prose">One <code>CycleYear</code> JSON object holds up to 400 days of cycle and health tracking. Only <code>start</code> and <code>days</code> are required; every other section is optional and costs near-zero space when omitted.</p>
${inventoryDiagram()}
<p class="m-inv-hint">Scroll sideways to inspect the full diagram, or read the grouped field reference below.</p>
<p class="prose note">To see how the input model connects to lifting, omission-only planning, the codec and the QR code, see <a href="../../../reference/architecture/">Architecture &amp; data flow</a>.</p>
</section>

<section id="conventions">
<h2>Core rules</h2>
<div class="m-rules-grid">
  <div class="m-rule-card">
    <h3>1. Day-indexed arrays</h3>
    <p>Day <code>0</code> is <code>start</code>. Index <code>i</code> of every daily array is day <code>i</code>. Arrays may be shorter than <code>days</code> (trailing days are not recorded) but never longer.</p>
  </div>
  <div class="m-rule-card teal">
    <h3>2. Three-way absence</h3>
    <p><code>null</code>, <code>[]</code>, or an absent field always means <em>not recorded</em>—never "no". Explicit negatives use their own values (<code>"no-bleeding"</code>, pain <code>0</code>, <code>"not-taken"</code>); <code>coverage[]</code> carries logging-completeness statements.</p>
  </div>
  <div class="m-rule-card purple">
    <h3>3. Built-ins + escapes</h3>
    <p>Built-in vocabularies are compact shortcuts, never ceilings. Every coded slot accepts any <a href="#def-ConceptKey"><code>ConceptKey</code></a> (SNOMED CT ID or <code>system|code</code>), and <code>labels</code> carries display text for non-standard codes.</p>
  </div>
  <div class="m-rule-card amber">
    <h3>4. Times, repeats &amp; integers</h3>
    <p>Any day holds a plain value or an array of <code>{"value", "time?"}</code> entries (repeats and disagreements preserved verbatim). All numbers are exact JSON integers at a stated scale (<code>0.01°</code>, <code>mL</code>, <code>min</code>, or <code>scale 0..6</code>).</p>
  </div>
</div>
<p class="prose">In FHIR, a valid model corresponds one-to-one with the <a href="../../../reference/profiles/">${PAGE_NAMES.profiles}</a>: any Bundle conforming to those profiles lifts into this model with nothing lost.</p>
</section>

<section id="fields">
<h2>Top-level fields</h2>
<p class="prose">Every property of the root <code>CycleYear</code> object, grouped to match the inventory diagram above.</p>
${fieldGroups
  .map(
    (g) => `<h3 class="m-group-h" id="${esc(g.id)}">${esc(g.title)}</h3>
${g.lead ? `<p class="prose note">${esc(g.lead)}</p>` : ""}
${fieldCards(props, g.keys, req)}`,
  )
  .join("\n")}
</section>

<section id="objects">
<h2>Object shapes</h2>
<p class="prose">The nested objects referenced by the top-level fields above. Unknown properties are rejected on every object.</p>
${objectGroups
  .map((g) => {
    const items = g.names.filter((name) => defs[name]);
    if (!items.length) return "";
    return `<h3 class="m-group-h">${esc(g.title)}</h3>\n${items.map((name) => objectCard(name, defs[name]!)).join("\n")}`;
  })
  .join("\n")}
</section>

<section id="values">
<h2>Built-in vocabularies &amp; code lists</h2>
<p class="prose">Expand any table below to inspect its exact string values and FHIR mappings. Built-in tables compress to a few bits; any coded slot also accepts arbitrary escape concepts.</p>
${constLists.map(([k, n]) => constListDisclosure(k, n)).join("\n")}

<h3 class="m-group-h" id="code-lists">Profile &amp; reservation code lists</h3>
<p class="prose note">These code lists govern which custom series automatically receive the FHIR <code>vital-signs</code> category and which built-in codes must use their dedicated top-level field instead of <code>custom[]</code> or <code>intervals[]</code>.</p>
${codeSets.map(([k, n]) => codeSetDisclosure(k, n)).join("\n")}
</section>

<section id="scalars">
<h2>Formats &amp; cross-field rules</h2>
<div class="m-scalars">
${scalars
  .map((k) => {
    const n = defs[k]!;
    return `<div class="m-scalar" id="def-${esc(k)}">
  <div class="m-scalar-head"><code>${esc(k)}</code><span class="m-scalar-ex">${scalarMeta[k] ?? ""}</span></div>
  <p>${inline(n.description ?? n.title ?? "")}</p>
</div>`;
  })
  .join("\n")}
</div>

<h3 class="m-group-h" id="rules">Rules a JSON Schema cannot express</h3>
<p class="prose">A document that passes JSON Schema validation can still be rejected by <code>validate()</code> and the codec's encoder if it breaks any of these cross-field rules:</p>
<ul class="dense prose">${rules.map((r) => `<li>${r}</li>`).join("")}</ul>
${after ? `<p class="prose note">${inline(after)}</p>` : ""}
</section>

<section id="typescript">
<h2>Normative TypeScript &amp; examples</h2>
<p class="prose">Browse realistic full-year JSON models directly (each paired with its card and FHIR Bundle on the <a href="../../../reference/#sample-files">Reference page</a>):</p>
<div class="m-samples-strip">
  <a href="../examples/power-tracker.model.json">power-tracker</a>
  <a href="../examples/med-doses.model.json">med-doses</a>
  <a href="../examples/bbt-exclusions-and-fever.model.json">bbt-exclusions-and-fever</a>
  <a href="../examples/vitals-follow-up.model.json">vitals-follow-up</a>
  <a href="../examples/bp-twice-daily.model.json">bp-twice-daily</a>
  <a href="../examples/own-vocabulary.model.json">own-vocabulary</a>
  <a href="../examples/timestamped.model.json">timestamped</a>
</div>

<details class="m-disclosure">
  <summary><code>model.d.ts</code> <span class="m-sum-title">Full normative TypeScript definition</span> <span class="m-pill">${types.split("\n").length} lines</span></summary>
  <div class="m-disc-body">
    <p class="prose note"><a href="../model.d.ts" download>Download model.d.ts</a> · <a href="../model.d.ts.txt">Open raw text</a></p>
    <pre tabindex="0" class="ts"><code>${highlightTs(types)}</code></pre>
  </div>
</details>

<details class="m-disclosure" id="smallest">
  <summary><code>minimal-teaching.model.json</code> <span class="m-sum-title">Three months of bleeding days, explained line by line</span> <span class="m-pill">starter example</span></summary>
  <div class="m-disc-body">
    <pre tabindex="0"><code>${esc(teaching)}</code></pre>
    ${notes}
  </div>
</details>
</section>

</div></div>`;

  return page({
    title: "Input model: cycle-year codec",
    description:
      "The cycle-year input model: an inventory diagram of what a CycleYear JSON object carries, grouped field reference, object shapes, vocabularies, and normative TypeScript.",
    current: "reference",
    root: "../../../",
    body,
    mainClass: "docpage modelpage",
  }).replace(
    "</body>",
    `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`,
  );
}
