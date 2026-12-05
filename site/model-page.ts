// The "Input model" page (codecs/cycle-log/input-model/), generated at build time from:
//   codecs/cycle-log/model.d.ts           the normative TypeScript definition
//   codecs/cycle-log/model.schema.json    derived JSON Schema 2020-12
//   codecs/cycle-log/examples/            sample models and teaching example
//
// Structured as clear, mobile-first reference documentation: leads with an inventory diagram
// of what a CycleLog object carries, groups fields by clinical role, keeps types human-readable,
// and tucks large code lists and raw TypeScript inside clean disclosures.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { esc, page } from "./layout.ts";
import { tocHtml } from "./docs.ts";
import { PAGE_NAMES } from "./shared/terms.ts";
import { MAX_DAYS } from "../codecs/cycle-log/model.ts";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import {
  BUILTIN_CONDITIONS,
  BUILTIN_MEDICATIONS,
  BUILTIN_SYMPTOMS,
  CONDITION_KEY_BY_KIND,
  EXCLUDE_REASON_KEY,
  FLOW_VALUE,
  INTERVAL_CODE,
  LEVEL_NAMES,
  LEVELS,
  MEDICATION_KEY_BY_KIND,
  OBS,
  parseConcept,
  PROCEDURE_CODE,
  QUESTIONS,
  SYMPTOM_KEY_BY_KIND,
  SYS,
} from "../codecs/cycle-log/vocab.ts";

const dir = join(import.meta.dir, "../codecs/cycle-log");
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
      return alts.map(typeOf).join(" or ");
    }
  }
  const types: string[] = Array.isArray(n.type) ? n.type : n.type ? [n.type] : [];
  const nonNull = types.filter((t) => t !== "null");
  let t = nonNull.join(" or ") || "any";
  if (nonNull.includes("array")) {
    const it = n.items as Node | undefined;
    if (it?.$ref) return `Array of ${defLink(defName(it.$ref))}`;
    if (it?.title === "ObservationEntry" && it.properties?.date && it.properties?.value) {
      return `Array of ${defLink("ObservationEntry")}&lt;${typeOf(it.properties.value)}&gt;`;
    }
    if (it?.anyOf || it?.oneOf) {
      const alts = ((it.anyOf ?? it.oneOf) as Node[]).filter((x) => x.type !== "null");
      return `Array of ${alts.map(typeOf).join(" | ")}`;
    }
    return `Array of ${typeOf(it)}`;
  }
  return t;
}

function fmtRange(min: number | undefined, max: number | undefined): string {
  if (min === -999999999.999999 && max === 999999999.999999) return "|v| < 10⁹ (≤ 6 decimals)";
  if (min === 0.000001 && max === 999999999.999999) return "0 < v < 10⁹ (≤ 6 decimals)";
  return `${min ?? "…"}–${max ?? "…"}`;
}

function boundsOf(n: Node): string {
  const b: string[] = [];
  if (n.minimum !== undefined || n.maximum !== undefined) b.push(fmtRange(n.minimum, n.maximum));
  if (n.maxLength !== undefined) b.push(`≤ ${n.maxLength} chars`);
  if (n.maxItems !== undefined && n.maxItems !== MAX_DAYS) b.push(`≤ ${n.maxItems} items`);
  if (n.maxProperties !== undefined && n.maxProperties !== MAX_DAYS) b.push(`≤ ${n.maxProperties} keys`);
  // Look inside ObservationEntry<number>[] items for numeric bounds (e.g. pain 0-10, volume 0-500, sleep 0-1440)
  const itemVal = n.items?.properties?.value as Node | undefined;
  if (itemVal && (itemVal.type === "integer" || itemVal.type === "number") && (itemVal.minimum !== undefined || itemVal.maximum !== undefined)) {
    b.push(`${fmtRange(itemVal.minimum, itemVal.maximum)} per entry`);
  }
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
  if (sys === "https://joshuamandel.com/shc2-poc/CodeSystem/cycle-log") return { system: "cycle-log", code };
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

function systemShortName(uri: string): string {
  if (uri === SYS.sct) return "SNOMED CT";
  if (uri === SYS.loinc) return "LOINC";
  if (uri === SYS.rxnorm) return "RxNorm";
  if (uri === SYS.ucum) return "UCUM";
  if (uri === SYS.proposed) return "cycle-log";
  if (uri === SYS.conditionClinical) return "condition-clinical";
  if (uri === "http://hl7.org/fhir/CodeSystem/medication-statement-status") return "medication-statement-status";
  return uri.replace(/^https?:\/\//, "");
}

function cleanVocabDesc(s: string): string {
  return s.replace(/;\s*the first 14 are the starter set of the Period Tracking guide the design started from\.?/i, ".");
}

function resolveVocabCoding(
  defName: string,
  val: string,
  fallbackDesc: string,
): { system: string; code: string; display: string; note?: string } {
  const desc = fallbackDesc.replace(/\.$/, "");
  if (defName === "SymptomKind") {
    const key = (SYMPTOM_KEY_BY_KIND as Record<string, string>)[val] ?? val;
    const c = parseConcept(key);
    const entry = BUILTIN_SYMPTOMS.find((e) => e.id === key);
    return { system: c.system, code: c.code, display: entry?.label ?? desc };
  }
  if (defName === "MedicationKind") {
    const key = (MEDICATION_KEY_BY_KIND as Record<string, string>)[val] ?? val;
    const c = parseConcept(key);
    const entry = BUILTIN_MEDICATIONS.find((e) => e.id === key);
    return { system: c.system, code: c.code, display: entry?.label ?? desc };
  }
  if (defName === "ConditionKind") {
    const key = (CONDITION_KEY_BY_KIND as Record<string, string>)[val] ?? val;
    const c = parseConcept(key);
    const entry = BUILTIN_CONDITIONS.find((e) => e.id === key);
    return { system: c.system, code: c.code, display: entry?.label ?? desc };
  }
  if (defName === "Bleeding") {
    const fk = FLOW_VALUE[val];
    if (fk) {
      const c = parseConcept(fk);
      return {
        system: c.system,
        code: c.code,
        display: desc,
        note: val === "flow-none" ? "paired with menstrual-bleeding = false" : "paired with menstrual-bleeding = true",
      };
    }
    return {
      system: SYS.proposed,
      code: val === "no-bleeding" ? "menstrual-bleeding = false" : "menstrual-bleeding = true",
      display: desc,
    };
  }
  if (defName === "ExcludeReason") {
    const key = (EXCLUDE_REASON_KEY as Record<string, string>)[val];
    const c = key ? parseConcept(key) : { system: SYS.proposed, code: val };
    return { system: c.system, code: c.code, display: desc };
  }
  const seriesMap: Record<string, keyof typeof LEVELS> = {
    Mucus: "mucus",
    OvulationTest: "ovulationTest",
    TestResult: "progesteroneTest",
    Sex: "sex",
    Mood: "mood",
    Energy: "energy",
  };
  const series = seriesMap[defName];
  if (series) {
    const idx = (LEVEL_NAMES[series] as readonly string[]).indexOf(val);
    const key = idx >= 0 ? LEVELS[series][idx] : undefined;
    const c = key ? parseConcept(key) : { system: SYS.proposed, code: val };
    return { system: c.system, code: c.code, display: desc };
  }
  if (defName === "IntervalKind") {
    const iv = (INTERVAL_CODE as Record<string, { code: string; value: string }>)[val];
    if (iv) {
      const v = parseConcept(iv.value);
      const obs = parseConcept(iv.code);
      return { system: v.system, code: v.code, display: desc, note: `Observation.code: LOINC ${obs.code}` };
    }
  }
  if (defName === "ProcedureKind") {
    const key = (PROCEDURE_CODE as Record<string, string>)[val];
    const c = key ? parseConcept(key) : { system: SYS.sct, code: val };
    return { system: c.system, code: c.code, display: desc };
  }
  if (defName === "Question") {
    const q = (QUESTIONS as Record<string, { code: string; unit?: string }>)[val];
    if (q) {
      const c = parseConcept(q.code);
      return { system: c.system, code: c.code, display: desc, note: q.unit ? `UCUM unit: ${q.unit}` : undefined };
    }
  }
  if (defName === "UsualCycleLength" || defName === "PeriodsStopped" || defName === "YesNo") {
    const qName =
      defName === "UsualCycleLength"
        ? "usual-cycle-length"
        : defName === "PeriodsStopped"
          ? "periods-stopped"
          : "period-in-last-year";
    const ans = (QUESTIONS[qName] as { answers: Record<string, string> }).answers[val];
    return { system: SYS.loinc, code: ans ?? val, display: desc };
  }
  if (defName === "MedStatus") {
    return {
      system: "http://hl7.org/fhir/CodeSystem/medication-statement-status",
      code: val === "taken" ? "completed" : "not-taken",
      display: desc,
    };
  }
  if (defName === "ConditionStatus") {
    return { system: SYS.conditionClinical, code: val, display: desc };
  }
  if (defName === "TemperatureUnit") {
    return { system: SYS.ucum, code: val, display: desc };
  }
  if (defName === "PillLog") {
    return {
      system: SYS.proposed,
      code: val === "taken" ? "contraceptive-pill-taken = true" : "contraceptive-pill-taken = false",
      display: desc,
    };
  }
  if (defName === "SkinTempKind") {
    return {
      system: SYS.proposed,
      code: val === "deviation" ? OBS.skinTempDeviation.code : OBS.skinTempAbsolute.code,
      display: desc,
    };
  }
  return { system: SYS.proposed, code: val, display: desc };
}

function constListDisclosure(name: string, n: Node): string {
  const opts = ((n.oneOf ?? n.anyOf ?? []) as Node[]).filter((o) => o.const !== undefined);
  const title = cleanVocabDesc(String(n.title ?? ""));
  const desc = cleanVocabDesc(String(n.description ?? ""));
  const rows = opts
    .map((o) => {
      const val = String(o.const);
      const r = resolveVocabCoding(name, val, String(o.description ?? ""));
      const sysShort = systemShortName(r.system);
      const note = r.note ? `<span class="m-code-note">${esc(r.note)}</span>` : "";
      return `<tr>`
        + `<td data-label="Model value"><code>${esc(val)}</code></td>`
        + `<td data-label="System"><span class="m-sys-name">${esc(sysShort)}</span><span class="m-sys-code"><code>${esc(r.system)}</code></span></td>`
        + `<td data-label="Code"><code>${esc(r.code)}</code></td>`
        + `<td data-label="Display">${inline(r.display)}${note}</td>`
        + `</tr>`;
    })
    .join("");
  return `<details class="m-disclosure" id="def-${esc(name)}">
  <summary><code>${esc(name)}</code> <span class="m-sum-title">${inline(title)}</span> <span class="m-pill">${opts.length} values</span></summary>
  <div class="m-disc-body">
    ${desc && desc !== title ? `<p class="prose">${inline(desc)}</p>` : ""}
    <div class="tablewrap stacks"><table class="m-vtable"><thead><tr><th>Model value</th><th>System</th><th>Code</th><th>Display</th></tr></thead><tbody>${rows}</tbody></table></div>
  </div>
</details>`;
}

function extractCodingPair(branch: Node): { system: string; codes: string[] } | null {
  if (branch.properties?.system?.const && Array.isArray(branch.properties?.code?.enum)) {
    return { system: String(branch.properties.system.const), codes: (branch.properties.code.enum as unknown[]).map(String) };
  }
  const itemProps = branch.properties?.coding?.items?.properties as Record<string, Node> | undefined;
  if (itemProps?.system?.const && Array.isArray(itemProps?.code?.enum)) {
    return { system: String(itemProps.system.const), codes: (itemProps.code.enum as unknown[]).map(String) };
  }
  return null;
}

function isCodingCodeSet(n: Node): boolean {
  if (extractCodingPair(n)) return true;
  if (Array.isArray(n.anyOf) && n.anyOf.length > 0 && n.anyOf.every((b: Node) => extractCodingPair(b) !== null)) {
    return true;
  }
  return Array.isArray(n.enum) && n.enum.length > 0;
}

function codeSetDisclosure(name: string, n: Node): string {
  // Group cleanly by code system so long canonical URIs are stated ONCE per group, never repeated 30 times
  const groups = new Map<string, { short: string; uri: string; codes: string[] }>();
  let total = 0;
  const addGroup = (uri: string, codes: string[]) => {
    const short = systemShortName(uri);
    const existing = groups.get(uri) ?? { short, uri, codes: [] };
    existing.codes.push(...codes);
    groups.set(uri, existing);
    total += codes.length;
  };
  const direct = extractCodingPair(n);
  if (direct) {
    addGroup(direct.system, direct.codes);
  } else if (Array.isArray(n.anyOf)) {
    for (const b of n.anyOf as Node[]) {
      const pair = extractCodingPair(b);
      if (pair) addGroup(pair.system, pair.codes);
    }
  } else if (Array.isArray(n.enum)) {
    for (const v of n.enum as string[]) {
      const { system, code } = splitConceptKey(String(v));
      const uriMap: Record<string, string> = {
        LOINC: SYS.loinc,
        "SNOMED CT": SYS.sct,
        "cycle-log": SYS.proposed,
        UCUM: SYS.ucum,
      };
      addGroup(uriMap[system] ?? system, [code]);
    }
  }
  const body = [...groups.values()]
    .map(({ short, uri, codes }) => {
      const uriSpan = uri && uri !== short ? ` <span class="m-sys-uri">${esc(uri)}</span>` : "";
      const pills = codes.map((c) => `<code>${esc(c)}</code>`).join(" ");
      return `<div class="m-code-group"><h5>${esc(short)} (${codes.length})${uriSpan}</h5><div class="m-code-grid">${pills}</div></div>`;
    })
    .join("");
  return `<details class="m-disclosure" id="def-${esc(name)}">
  <summary><code>${esc(name)}</code> <span class="m-sum-title">${inline(String(n.title ?? ""))}</span> <span class="m-pill">${total} codes</span></summary>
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
  <title id="inv-title">CycleLog input model inventory</title>
  <desc id="inv-desc">Visual inventory of the five sections of a CycleLog JSON object: card frame and metadata, whole-record context and history, built-in daily series as uniform dated arrays with readable keywords, custom series with valueType and FHIR R4 CodeableConcept extensibility, and FHIR dateTime, repeats and absence rules.</desc>

  <!-- 1. Card frame & metadata -->
  <rect x="8" y="8" width="1024" height="100" rx="11" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.5"/>
  <text x="22" y="29" font-size="11.5" font-weight="700" fill="#334155" letter-spacing="0.04em">1. CARD FRAME &amp; METADATA (ALL OPTIONAL &mdash; {} IS VALID; NO start / days / labels / tracking-window)</text>

  <rect x="20" y="39" width="326" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="32" y="57" font-size="11.5" font-weight="700" fill="#0f172a">exportedAt &amp; reduced</text>
  <text x="32" y="73" font-size="10.5" fill="#475569">exportedAt (FhirInstant &rarr; Bundle.timestamp; Z &amp; :00 ok)</text>
  <text x="32" y="88" font-size="10.5" fill="#475569">reduced: true &rarr; Bundle SUBSETTED tag</text>

  <rect x="357" y="39" width="326" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="369" y="57" font-size="11.5" font-weight="700" fill="#0f172a">patient (optional)</text>
  <text x="369" y="73" font-size="10.5" fill="#475569">family &bull; given (&le;3) &bull; birthDate (FhirDate)</text>
  <text x="369" y="88" font-size="10.5" fill="#475569">Omitted &rarr; identity-free Patient id "0"</text>

  <rect x="694" y="39" width="326" height="58" rx="7" fill="#ffffff" stroke="#cbd5e1"/>
  <text x="706" y="57" font-size="11.5" font-weight="700" fill="#0f172a">source (optional)</text>
  <text x="706" y="73" font-size="10.5" fill="#475569">name &bull; version (exporting app / wearable Device)</text>
  <text x="706" y="88" font-size="10.5" fill="#475569">Displays &amp; text live inline on FHIR CodeableConcept</text>

  <!-- 2. Whole-record context & history -->
  <rect x="8" y="120" width="356" height="252" rx="11" fill="#f0fdfa" stroke="#0d9488" stroke-width="1.6"/>
  <text x="22" y="142" font-size="11.5" font-weight="700" fill="#0f766e" letter-spacing="0.04em">2. WHOLE-RECORD CONTEXT &amp; HISTORY</text>

  <rect x="20" y="152" width="332" height="46" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="171" font-size="11" font-weight="700" fill="#115e59">conditions[]</text>
  <text x="108" y="171" font-size="10.5" fill="#334155">15 ConditionKind + escape</text>
  <text x="30" y="188" font-size="10" fill="#475569">code: ConditionKind | CodeableConcept, opt status, onset</text>

  <rect x="20" y="206" width="332" height="46" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="225" font-size="11" font-weight="700" fill="#115e59">intervals[]</text>
  <text x="108" y="225" font-size="10.5" fill="#334155">CalendarDate start..end</text>
  <text x="30" y="242" font-size="10" fill="#475569">kind (contraception, pregnant, breastfeeding) or {code, value}</text>

  <rect x="20" y="260" width="332" height="46" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="279" font-size="11" font-weight="700" fill="#115e59">procedures[]</text>
  <text x="108" y="279" font-size="10.5" fill="#334155">13 ProcedureKind + escape</text>
  <text x="30" y="296" font-size="10" fill="#475569">{date: FhirDateTime, code: ProcedureKind | CodeableConcept}</text>

  <rect x="20" y="314" width="332" height="46" rx="6" fill="#ffffff" stroke="#99f6e4"/>
  <text x="30" y="333" font-size="11" font-weight="700" fill="#115e59">answers[]</text>
  <text x="108" y="333" font-size="10.5" fill="#334155">7 LOINC screening questions</text>
  <text x="30" y="350" font-size="10" fill="#475569">{date: DateTime, question, value} (menarche, cycle length, ...)</text>

  <!-- 3. Daily tracking series -->
  <rect x="378" y="120" width="654" height="252" rx="11" fill="#eff6ff" stroke="#2563eb" stroke-width="1.6"/>
  <text x="392" y="142" font-size="11.5" font-weight="700" fill="#1d4ed8" letter-spacing="0.04em">3. BUILT-IN DAILY SERIES (READABLE KEYWORDS &amp; UNIFORM { date, ... }[] ARRAYS)</text>

  <rect x="390" y="152" width="630" height="66" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="170" font-size="11" font-weight="700" fill="#1e3a8a">Menstruation &amp; pain</text>
  <text x="402" y="187" font-size="10.5" fill="#334155"><tspan font-weight="700">bleeding</tspan>: {date, value} flow (spotting / light / moderate / heavy) + explicit no-bleeding / flow-none</text>
  <text x="402" y="205" font-size="10.5" fill="#334155"><tspan font-weight="700">volume</tspan>: 0..500 mL &bull; <tspan font-weight="700">pain</tspan>: 0..10 &bull; <tspan font-weight="700">symptoms</tspan>: SymptomKind (35) | CodeableConcept</text>

  <rect x="390" y="226" width="630" height="72" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="244" font-size="11" font-weight="700" fill="#1e3a8a">Fertility &amp; temperature (natural decimals, &le; 2 places)</text>
  <text x="402" y="261" font-size="10.5" fill="#334155"><tspan font-weight="700">bbt</tspan>: {unit, entries: [{date, value, excluded?, excludeReason?}]} (distinct from LOINC 8310-5 fever)</text>
  <text x="402" y="277" font-size="10.5" fill="#334155"><tspan font-weight="700">skinTemp</tspan>: {kind, unit, entries: TempEntry[]} (wearable deviation or absolute)</text>
  <text x="402" y="292" font-size="10.5" fill="#334155"><tspan font-weight="700">mucus</tspan> &bull; <tspan font-weight="700">ovulationTest</tspan> &bull; <tspan font-weight="700">progesteroneTest</tspan> &bull; <tspan font-weight="700">pregnancyTest</tspan> &bull; <tspan font-weight="700">sex</tspan> (keywords | CodeableConcept)</text>

  <rect x="390" y="306" width="630" height="56" rx="7" fill="#ffffff" stroke="#bfdbfe"/>
  <text x="402" y="324" font-size="11" font-weight="700" fill="#1e3a8a">Wellbeing &amp; medications</text>
  <text x="402" y="340" font-size="10.5" fill="#334155"><tspan font-weight="700">mood</tspan> (7-pt) &bull; <tspan font-weight="700">energy</tspan> (4-pt) &bull; <tspan font-weight="700">sleep</tspan> (0..1440 min) &bull; <tspan font-weight="700">pill</tspan> (taken / missed)</text>
  <text x="402" y="355" font-size="10.5" fill="#334155"><tspan font-weight="700">medications</tspan>: {date, code: MedicationKind (7) | CodeableConcept, status, dose?: {value, unit}}[]</text>

  <!-- 4. Custom series & extensibility -->
  <rect x="8" y="384" width="510" height="144" rx="11" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.6"/>
  <text x="22" y="406" font-size="11.5" font-weight="700" fill="#6d28d9" letter-spacing="0.04em">4. EXTENSIBILITY: custom[] (UP TO 32 SERIES) &amp; CodeableConcept</text>

  <rect x="20" y="416" width="486" height="100" rx="7" fill="#ffffff" stroke="#ddd6fe"/>
  <text x="32" y="435" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">valueType:</tspan> "boolean", "coded", "quantity" (UCUM, &le; 6 dp), "components" (&le;16)</text>
  <text x="32" y="454" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">R4 vital signs:</tspan> BP (85354-9), HR (8867-4), weight (29463-7), fever (8310-5)</text>
  <text x="42" y="469" font-size="10" fill="#475569">automatically emit FHIR vital-signs category and enforce R4 profile units</text>
  <text x="32" y="488" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">FHIR CodeableConcept:</tspan> {coding: [{system, code, display?}], text?} or text-only {text}</text>
  <text x="32" y="506" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Offline displays &amp; text:</tspan> preserved on ANY non-built-in escape (SNOMED, RxNorm, tags)</text>

  <!-- 5. Entries, FHIR dateTime & absence rules -->
  <rect x="532" y="384" width="500" height="144" rx="11" fill="#fffbeb" stroke="#d97706" stroke-width="1.6"/>
  <text x="546" y="406" font-size="11.5" font-weight="700" fill="#b45309" letter-spacing="0.04em">5. UNIFORM ENTRIES, FHIR dateTime &amp; ABSENCE RULES</text>

  <rect x="544" y="416" width="476" height="100" rx="7" fill="#ffffff" stroke="#fde68a"/>
  <text x="556" y="435" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Two-way absence:</tspan> omitted entry / [] / absent field = not recorded (never "no");</text>
  <text x="566" y="450" font-size="10" fill="#475569">explicit negatives record "no" (no-bleeding, pain 0, pill missed, not-taken)</text>
  <text x="556" y="469" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">FHIR DateTime on every entry:</tspan> "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM(:SS)?(Z|&plusmn;HH:MM)"</text>
  <text x="566" y="484" font-size="10" fill="#475569">multiple entries on one date &amp; disagreements are just more elements in the array</text>
  <text x="556" y="505" font-size="10.5" fill="#334155">&bull; <tspan font-weight="700">Canonical normalization:</tspan> same facts in any order &rArr; identical card bytes</text>
</svg>
</div>`;
}

/* ---------------- page CSS (mobile-first, self-contained) ---------------- */

const PAGE_CSS = `<style>
.modelpage .doc,.modelpage .doc-body,.modelpage section,.modelpage .m-fields,.modelpage .m-obj,.modelpage .m-scalar,.modelpage details.m-disclosure{min-width:0;max-width:100%}
.m-inv-wrap{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:12px;padding:.75rem;margin:.75rem 0 1.25rem;overflow-x:auto;-webkit-overflow-scrolling:touch;max-width:100%}
.m-inv-wrap svg{display:block;margin:0 auto;width:100%;min-width:680px;height:auto}
.m-inv-hint{display:none;font-size:.82rem;color:var(--fg-2,#64748b);margin:.25rem 0 0}
@media (max-width:48rem){.m-inv-hint{display:block}}

.m-rules-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:.75rem;margin:1rem 0 1.5rem}
.m-rule-card{background:var(--surface,#fff);border:1px solid var(--border,#cbd5e1);border-radius:10px;padding:.85rem 1rem;border-top:3px solid #2563eb;min-width:0}
.m-rule-card.teal{border-top-color:#0d9488}.m-rule-card.purple{border-top-color:#7c3aed}.m-rule-card.amber{border-top-color:#d97706}
.m-rule-card h3{margin:0 0 .35rem;font-size:.95rem}.m-rule-card p{margin:0;font-size:.87rem;color:var(--fg-2,#475569);line-height:1.48}

.m-fields{border:1px solid var(--border,#cbd5e1);border-radius:10px;background:var(--surface,#fff);overflow:hidden;margin:.6rem 0 1.25rem}
.m-field{padding:.7rem .95rem;border-top:1px solid var(--border-subtle,#e2e8f0)}
.m-field:first-child{border-top:none}
.m-field-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.35rem .6rem;margin-bottom:.25rem}
.m-field-name{font-weight:700;font-size:.92rem;background:transparent;padding:0;color:var(--fg-1,#0f172a)}
.m-field-type{font-size:.84rem;color:var(--fg-2,#475569);min-width:0;overflow-wrap:anywhere}
.m-field-type code{font-size:.82rem}
.m-sub{color:var(--fg-2,#64748b);font-size:.8rem}
.m-badge.req{font-size:.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.03em;padding:.1rem .4rem;border-radius:4px;background:#dbeafe;color:#1e40af}
.m-bounds{font-size:.78rem;color:#0f766e;background:#f0fdfa;border:1px solid #99f6e4;border-radius:4px;padding:.05rem .4rem}
.m-field-desc{margin:0;font-size:.87rem;color:var(--fg-2,#475569);line-height:1.45}

.m-obj{margin:0 0 1.1rem}
.m-obj-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.4rem .6rem;margin:0 0 .25rem}
.m-obj-head h4{margin:0;font-size:1rem}
.m-obj-count{font-size:.78rem;color:var(--fg-2,#64748b)}
.m-obj-desc{margin:0 0 .45rem;font-size:.88rem;color:var(--fg-2,#475569)}

details.m-disclosure{border:1px solid var(--border,#cbd5e1);border-radius:9px;background:var(--surface,#fff);margin:.55rem 0;overflow:hidden}
details.m-disclosure>summary{cursor:pointer;padding:.65rem .85rem;text-indent:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:.25rem .5rem;font-size:.9rem;list-style:none}
details.m-disclosure>summary::-webkit-details-marker{display:none}
details.m-disclosure>summary::before{content:"▸";display:inline-block;width:auto;flex:none;text-indent:0;color:var(--fg-2,#64748b);font-size:.85rem;margin-right:.1rem}
details.m-disclosure[open]>summary::before{content:"▾"}
details.m-disclosure[open]>summary{border-bottom:1px solid var(--border-subtle,#e2e8f0);background:var(--bg-alt,#f8fafc)}
details.m-disclosure>summary>code{flex:none;max-width:100%;overflow-wrap:anywhere}
.m-sum-title{flex:1 1 11rem;min-width:0;color:var(--fg-2,#475569);font-size:.85rem;font-weight:400;line-height:1.35}
.m-pill{flex:none;margin-left:auto;font-size:.75rem;color:var(--fg-2,#475569);background:var(--bg-alt,#f1f5f9);border:1px solid var(--border-subtle,#e2e8f0);border-radius:999px;padding:.08rem .5rem;white-space:nowrap}
@media (max-width:40rem){.m-sum-title{flex:1 0 100%;order:3;padding-left:1.05rem;margin-top:.1rem}}
details.m-disclosure>.m-disc-body{margin:0;padding:.75rem .9rem}

table.m-vtable{width:100%;border-collapse:collapse;font-size:.84rem}
table.m-vtable th,table.m-vtable td{padding:.45rem .65rem .45rem 0;border-bottom:1px solid var(--border-subtle,#e2e8f0);text-align:left;vertical-align:top}
table.m-vtable td:first-child code,table.m-vtable .m-sys-code code{white-space:normal;overflow-wrap:anywhere}
table.m-vtable td:nth-child(3) code{white-space:nowrap}
.m-sys-name{display:block;font-weight:600;color:var(--fg-1,#0f172a);font-size:.82rem}
.m-sys-code{display:block;margin-top:.1rem}
.m-sys-code code{font-size:.74rem;color:var(--fg-2,#64748b);background:transparent;padding:0}
.m-code-note{display:block;font-size:.78rem;color:var(--fg-2,#64748b);margin-top:.15rem}
@media (max-width:44rem){
  .m-disc-body .tablewrap.stacks{overflow-x:visible;background:none}
  table.m-vtable,table.m-vtable tbody,table.m-vtable tr,table.m-vtable td{display:block;width:100%}
  table.m-vtable thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  table.m-vtable tr{padding:.55rem 0;border-bottom:1px solid var(--border,#cbd5e1)}
  table.m-vtable tr:last-child{border-bottom:none}
  table.m-vtable td{border:0;padding:.18rem 0}
  table.m-vtable td[data-label]::before{content:attr(data-label) ": ";display:inline;font-size:.76rem;font-weight:700;color:var(--fg-2,#475569)}
  table.m-vtable td:nth-child(3) code{white-space:normal;overflow-wrap:anywhere}
  .m-sys-name{display:inline}
  .m-sys-code{display:block;padding-left:.25rem}
}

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
      lead: "Every field is optional ({} is a valid CycleLog). Export timestamp, reduction flag, patient identity and source device are all optional; display text and plain-text labels live inline on FHIR CodeableConcept / Coding (and text-only { text } tags need no synthetic URI).",
      keys: ["exportedAt", "reduced", "patient", "source"],
    },
    {
      id: "fields-context",
      title: "Whole-record context & history",
      lead: "Diagnoses (ConditionKind or CodeableConcept), multi-day date spans, unified procedures (ProcedureKind or CodeableConcept with full or partial FHIR dateTime) and screening questions.",
      keys: ["conditions", "intervals", "procedures", "answers"],
    },
    {
      id: "fields-daily",
      title: "Built-in daily series",
      lead: "Uniform { date, ... }[] arrays using readable built-in keywords (SymptomKind, MedicationKind, Mucus, Sex, Mood, Energy, ExcludeReason, …), FHIR CodeableConcept escapes, and FHIR DateTime. Omitted dates mean not recorded; repeats and disagreements are just additional array elements.",
      keys: [
        "bleeding", "volume", "pain", "symptoms",
        "bbt", "skinTemp", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex",
        "mood", "energy", "sleep", "pill", "medications",
      ],
    },
    {
      id: "fields-custom",
      title: "Custom series",
      lead: "Up to 32 extra dated series with FHIR Observation valueType (\"boolean\" → valueBoolean, \"coded\" → valueCodeableConcept, \"quantity\" → valueQuantity in UCUM unit, or \"components\" → component[]), each using FHIR R4 CodeableConcept and { date, ... }[] entries.",
      keys: ["custom"],
    },
  ];
  // Catch any future schema property automatically so nothing can ever be silently dropped
  const listed = new Set(fieldGroups.flatMap((g) => g.keys));
  const extraProps = Object.keys(props).filter((k) => !listed.has(k));
  if (extraProps.length) fieldGroups.push({ id: "fields-other", title: "Other fields", lead: "", keys: extraProps });

  // Synthesize ObservationEntry<T> card so every link from the daily series resolves cleanly
  const objDefs: Record<string, Node> = {
    ...defs,
    ...(defs.ObservationEntry
      ? {}
      : {
          ObservationEntry: {
            type: "object",
            description:
              "One observation entry in a flat series array: a `DateTime` (day or timestamp) and its value. Identical entries and entries that disagree on the same date or time are all carried, each its own fact, never merged.",
            required: ["date", "value"],
            properties: {
              date: {
                $ref: "#/$defs/DateTime",
                description: "When the observation was recorded: calendar date or date with time and UTC offset.",
              },
              value: {
                type: "T",
                description: "The recorded value (matching the series' value type).",
              },
            },
          },
        }),
  };

  // Group object definitions by role
  const objectGroups: { title: string; names: string[] }[] = [
    {
      title: "Shared building blocks",
      names: ["CodeableConcept", "Coding", "ObservationEntry"],
    },
    {
      title: "Header & context objects",
      names: ["PatientInfo", "Source", "ConditionEntry", "BuiltinInterval", "CodedInterval", "Procedure", "Answer"],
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
        "CustomComponentsEntry", "CustomComponentValue",
      ],
    },
  ];
  const allObjNames = Object.entries(objDefs)
    .filter(([, n]) => n.type === "object" && n.properties)
    .map(([k]) => k);
  const groupedObjs = new Set(objectGroups.flatMap((g) => g.names));
  const otherObjs = allObjNames.filter((k) => !groupedObjs.has(k));
  if (otherObjs.length) objectGroups.push({ title: "Other objects", names: otherObjs });

  // Partition vocabularies (const-lists with meanings) vs code-set enums (R4VitalSignCode, ReservedSeriesCode, IntervalReservedCode)
  const constLists = Object.entries(defs).filter(
    ([, n]) => (n.oneOf ?? n.anyOf ?? []).length && (n.oneOf ?? n.anyOf).every((o: Node) => o.const !== undefined),
  );
  const codeSets = Object.entries(defs).filter(([, n]) => isCodingCodeSet(n));

  // Scalar formats with concrete examples (no regex noise)
  const scalarMeta: Record<string, string> = {
    CalendarDate: `Examples: <code>"2026-01-05"</code>, <code>"2028-02-29"</code> (real Gregorian date, <code>2000-01-01</code> to <code>2099-12-31</code>)`,
    DateTime: `Examples: <code>"2026-01-05"</code>, <code>"2026-01-05T07:30-05:00"</code>, <code>"2026-01-05T22:15:42Z"</code> (<code>Z</code> &amp; <code>:00</code> accepted)`,
    FhirDate: `Examples: <code>"2019"</code>, <code>"2023-05"</code>, <code>"2021-11-30"</code> (year, month, or day precision, <code>1900</code> to <code>2150</code>)`,
    FhirDateTime: `Examples: <code>"2021-04"</code>, <code>"2026-01-29T10:30-05:00"</code> (procedure date or timestamp, <code>1900</code> to <code>2150</code>; <code>Z</code> &amp; <code>:00</code> accepted)`,
    FhirInstant: `Examples: <code>"2026-12-04T14:30-06:00"</code>, <code>"2026-12-04T14:30:15Z"</code> (maps to FHIR <code>Bundle.timestamp</code>; <code>Z</code> &amp; <code>:00</code> accepted)`,
  };
  const scalars = ["CalendarDate", "DateTime", "FhirDate", "FhirDateTime", "FhirInstant"].filter((k) => defs[k]);

  // Cross-field rules from schema description
  const desc = String(schema.description ?? "");
  const rules = [...desc.matchAll(/^- ([a-z-]+): (.+)$/gm)].map((m) => `<b>${esc(m[1]!)}</b>: ${inline(m[2]!)}`);
  const after = desc.split("\n").filter((l) => !l.startsWith("- ") && l.trim()).slice(2).join(" ");

  const body = `${PAGE_CSS}
<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../">${PAGE_NAMES.codecs}</a></li><li><a href="../">cycle-log</a></li><li aria-current="page">Input model</li></ol></nav>

<div class="pagehead">
<h1>Input model</h1>
<p class="lede">The JSON an app writes to build a cycle-log card: readable built-in keywords, uniform <code>{ date, ... }[]</code> arrays, standard FHIR R4 <code>CodeableConcept</code> escapes, and FHIR <code>dateTime</code>, with zero FHIR Bundle boilerplate.</p>
<p>The TypeScript types in <code>model.d.ts</code> are normative; <code>model.schema.json</code> is derived from them. Where the two differ, the TypeScript definition and the codec's validator win.</p>
<ul class="downloads">
<li><a class="button primary" href="../model.d.ts" download>model.d.ts</a> <span class="note">normative TypeScript (<a href="../model.d.ts.txt">view raw</a>)</span></li>
<li><a class="button" href="../model.schema.json">model.schema.json</a> <span class="note">derived JSON Schema 2020-12</span></li>
<li><a class="button" href="../#sample-files">${SAMPLES.length} sample models</a> <span class="note">realistic JSON records with cards &amp; FHIR</span></li>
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
<p class="prose">One <code>CycleLog</code> JSON object holds consumer cycle tracking as uniform <code>{ date, ... }[]</code> arrays whose earliest to latest recorded date spans up to 10,000 days (~27 years), bounded naturally by QR byte capacity. Every field is optional (<code>{}</code> is valid)&mdash;there is no <code>start</code>, no <code>days</code>, no root <code>labels</code>, and no synthetic <code>tracking-window</code> Observation; omitted sections cost near-zero space.</p>
${inventoryDiagram()}
<p class="m-inv-hint">Scroll sideways to inspect the full diagram, or read the grouped field reference below.</p>
<p class="prose note">To see how the input model connects to lifting, omission-only planning, the codec and the QR code, see <a href="../../../reference/architecture/">Architecture &amp; data flow</a>.</p>
</section>

<section id="conventions">
<h2>Core rules</h2>
<div class="m-rules-grid">
  <div class="m-rule-card">
    <h3>1. Uniform <code>{ date, ... }[]</code> arrays</h3>
    <p>Every observation series is a flat array of dated objects&mdash;no date-string map keys, no polymorphic <code>T | Entry[]</code> unions, and no <code>start</code>, <code>days</code>, or <code>DayIndex</code>. Repeats and same-day disagreements are simply extra array elements, preserved verbatim.</p>
  </div>
  <div class="m-rule-card teal">
    <h3>2. Two-way absence</h3>
    <p>An omitted entry, <code>[]</code>, or an absent / <code>null</code> optional field always means <em>not recorded</em>&mdash;never "no". Explicit negatives use their own values (<code>"no-bleeding"</code>, pain <code>0</code>, sex <code>"none"</code>, <code>"not-taken"</code>, <code>false</code>); canonical JSON omits absent and empty optional fields.</p>
  </div>
  <div class="m-rule-card purple">
    <h3>3. Readable keywords + FHIR <code>CodeableConcept</code></h3>
    <p>Built-in slots use readable string keywords (<a href="#def-SymptomKind"><code>SymptomKind</code></a>, <a href="#def-MedicationKind"><code>MedicationKind</code></a>, <a href="#def-ConditionKind"><code>ConditionKind</code></a>, etc.) that expand to canonical SNOMED CT / LOINC / <code>cycle-log</code> codings. Escapes and <code>custom[]</code> use FHIR R4 <a href="#def-CodeableConcept"><code>CodeableConcept</code></a> (<code>{ coding: [{ system, code, display? }], text? }</code> or text-only <code>{ text }</code>), preserving <code>display</code> and <code>text</code> on any non-built-in escape concept without fake app URIs.</p>
  </div>
  <div class="m-rule-card amber">
    <h3>4. FHIR <code>dateTime</code>, decimals &amp; <code>valueType</code></h3>
    <p>Entries use FHIR <a href="#def-DateTime"><code>DateTime</code></a> / <a href="#def-FhirDateTime"><code>FhirDateTime</code></a> / <a href="#def-FhirInstant"><code>FhirInstant</code></a> (<code>"Z"</code> and <code>":00"</code> accepted) and natural JSON decimals (&le; 2 dp for temperatures, &le; 6 for doses and quantities). Custom series declare FHIR <code>Observation.value[x]</code> via <code>valueType</code>: <code>"boolean"</code> (<code>valueBoolean</code>), <code>"coded"</code> (<code>valueCodeableConcept</code>), <code>"quantity"</code> (<code>valueQuantity</code>), or <code>"components"</code> (<code>component[]</code>).</p>
  </div>
</div>
<p class="prose">In FHIR, a valid model corresponds one-to-one with the <a href="../profiles/">${PAGE_NAMES.profiles}</a>: any Bundle conforming to those profiles lifts into this model with nothing lost.</p>
</section>

<section id="fields">
<h2>Top-level fields</h2>
<p class="prose">Every property of the root <code>CycleLog</code> object, grouped to match the inventory diagram above.</p>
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
    const items = g.names.filter((name) => objDefs[name]);
    if (!items.length) return "";
    return `<h3 class="m-group-h">${esc(g.title)}</h3>\n${items.map((name) => objectCard(name, objDefs[name]!)).join("\n")}`;
  })
  .join("\n")}
</section>

<section id="values">
<h2>Built-in vocabularies &amp; code lists</h2>
<p class="prose">Expand any table below to inspect its exact model values and FHIR mappings. Built-in keywords compress to a few bits and expand on decode to canonical SNOMED CT, LOINC, or <code>cycle-log</code> codings; every coded slot also accepts any FHIR R4 <a href="#def-CodeableConcept"><code>CodeableConcept</code></a> (coded with optional <code>display</code>/<code>text</code>, or text-only <code>{ text }</code>).</p>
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
<p class="prose">Browse realistic sample JSON models directly (each paired with its card and FHIR Bundle on the <a href="../#sample-files">cycle-log codec hub</a>):</p>
<div class="m-samples-strip">
  <a href="../examples/power-tracker.model.json">power-tracker</a>
  <a href="../examples/med-doses.model.json">med-doses</a>
  <a href="../examples/bbt-exclusions-and-fever.model.json">bbt-exclusions-and-fever</a>
  <a href="../examples/vitals-follow-up.model.json">vitals-follow-up</a>
  <a href="../examples/bp-twice-daily.model.json">bp-twice-daily</a>
  <a href="../examples/own-vocabulary.model.json">own-vocabulary</a>
  <a href="../examples/timestamped.model.json">timestamped</a>
  <a href="../examples/text-tags.model.json">text-tags</a>
  <a href="../examples/offline-displays.model.json">offline-displays</a>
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
    title: "Input model: cycle-log codec",
    description:
      "The cycle-log input model: an inventory diagram of what a CycleLog JSON object carries, grouped field reference, object shapes, vocabularies, and normative TypeScript.",
    current: "codecs",
    root: "../../../",
    body,
    mainClass: "docpage modelpage",
  }).replace(
    "</body>",
    `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`,
  );
}
