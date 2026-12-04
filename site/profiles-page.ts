// The "FHIR profiles" page (reference/profiles/), built from codecs/cycle-year/profiles/publish.ts at every
// site build: the profiles and value sets are listed, summarised and linked from what publication() returns,
// so a regenerated set needs no edit here. The wording of each summary is the generator's (summaries.json,
// rendered by summaryMarkdown); this file only arranges it.

import { publication, summaryMarkdown, type Summary } from "../codecs/cycle-year/profiles/publish.ts";
import { esc } from "./layout.ts";
import { PAGE_NAMES } from "./shared/terms.ts";

type Json = any;
const BASE = "https://joshuamandel.com/shc2-poc/";
/** A canonical URL as a link relative to reference/profiles/. */
const local = (url: string) => (url.startsWith(BASE) ? `../../${url.slice(BASE.length)}` : url);
const anchor = (name: string) => `p-${name.replace(/^cycle-year-/, "")}`;

/** The order resources are listed in: the Bundle first, then the record's resources as the decoder writes them. */
const RESOURCE_ORDER = ["Bundle", "Patient", "Device", "Observation", "MedicationStatement", "Procedure", "Condition"];

export function profilesPage(): { body: string; files: { path: string; text: string }[]; index: Json } {
  const pub = publication();
  const { index, summaries, residual } = pub;
  const byName = new Map<string, Summary>(summaries.map((s: Summary) => [s.name, s]));
  // binding strengths, read from the profiles themselves: each value set with every strength it is bound at
  const strengths = new Map<string, Set<string>>();
  for (const f of pub.files) {
    if (!f.path.startsWith("StructureDefinition/") || f.path.endsWith(".json")) continue;
    const sd = JSON.parse(f.text);
    for (const el of sd.differential?.element ?? []) if (el.binding?.valueSet) {
      const url = String(el.binding.valueSet).split("|")[0]!;
      (strengths.get(url) ?? strengths.set(url, new Set()).get(url)!).add(el.binding.strength);
    }
  }
  const profiles: Json[] = index.profiles;
  const types = [...new Set(profiles.map((p) => p.type))].sort((a, b) => (RESOURCE_ORDER.indexOf(a) + 1 || 99) - (RESOURCE_ORDER.indexOf(b) + 1 || 99));
  const table = types.map((t) => {
    const rows = profiles.filter((p) => p.type === t).map((p) => `<tr><th scope="row"><a href="#${anchor(p.name)}">${esc(p.title)}</a></th><td data-label="Carries">${esc(p.model)}</td><td data-label="JSON"><a href="${local(p.url)}.json"><code>${esc(p.name)}</code></a></td></tr>`).join("");
    return `<tr class="group"><th colspan="3" scope="colgroup">${esc(t)}</th></tr>${rows}`;
  }).join("");
  const md = (s: string) => Bun.markdown.html(s).replace(/<h2>/g, "<h3>").replace(/<\/h2>/g, "</h3>").replace(/<table>/g, '<div class="tablewrap"><table>').replace(/<\/table>/g, "</table></div>");
  const sums = profiles.map((p) => {
    const s = byName.get(p.name);
    return s ? `<section class="profile" id="${anchor(p.name)}">${md(summaryMarkdown(s))}<p class="note"><a href="${local(p.url)}.json">The profile as JSON</a>, also at its canonical address <a href="${local(p.url)}"><code>${esc(p.url)}</code></a>.</p></section>` : "";
  }).join("");
  const vsRows = (index.valueSets as Json[]).map((v) => {
    const st = [...(strengths.get(v.url) ?? [])];
    return `<tr><th scope="row"><a href="${local(v.url)}.json">${esc(v.title)}</a></th><td data-label="Concepts" class="n">${v.concepts}</td><td data-label="Binding">${st.length ? esc(st.join(", ")) : "not bound"}</td></tr>`;
  }).join("");
  const resRows = (residual as Json[]).map((r) => `<tr><th scope="row"><code>${esc(r.id)}</code></th><td data-label="Rule">${esc(r.rule)}</td><td data-label="Why outside">${esc(r.why)}</td><td data-label="Kind">${esc(r.kind)}</td></tr>`).join("");
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Reference</a></li><li aria-current="page">${PAGE_NAMES.profiles}</li></ol></nav>
<div class="pagehead"><h1>${PAGE_NAMES.profiles}</h1>
<p class="lede">The cycle-year codec's FHIR R4 profiles: what a Bundle may hold to be exactly a card's record.</p></div>
<section id="contract"><h2>The contract</h2>
<p class="prose">The profiles allow exactly what the <a href="../../codecs/cycle-year/input-model/">input model</a> can say, and nothing else: every other element, extension and modifier value is forbidden. A Bundle that conforms lifts into the model exactly, and the Bundle the decoder writes from a card always conforms. A Bundle that goes beyond them can still be lifted (the <a href="../../fit/">fit page</a> does it), but that is a reduction: what does not fit is left out or changed, each with a reason, and the card is marked as reduced.</p>
<p class="prose">The profiles are differentials generated from the model (${profiles.length} StructureDefinitions and ${index.valueSets.length} ValueSets); snapshots are not published, as validators build them from the differentials. Each is served at its canonical URL and again with <code>.json</code>. The concepts are in the project's <a href="../registry/#codesystem">CodeSystem</a>. The index of profiles, value sets and residual rules is <a href="../../codecs/cycle-year/profiles/index.json"><code>index.json</code></a>; the summaries below are <a href="../../codecs/cycle-year/profiles/summaries.json"><code>summaries.json</code></a>. How they are made and tested: <a href="https://github.com/jmandel/shc2-poc/blob/main/codecs/cycle-year/profiles/PROFILES.md"><code>PROFILES.md</code></a>.</p>
<p class="prose">To validate Bundles with the HL7 validator against the generated definitions (as the repository does):</p>
<pre><code>R4_DEFINITIONS=&lt;dir&gt; PUBLISHER_JAR=&lt;jar&gt; SCRATCH=&lt;dir&gt; bun codecs/cycle-year/profiles/validate.ts</code></pre>
</section>
<section id="profiles"><h2>The profiles</h2>
<div class="tablewrap stacks"><table class="profiles"><thead><tr><th>Profile</th><th>Carries, in the model</th><th>JSON</th></tr></thead><tbody>${table}</tbody></table></div>
</section>
<section id="valuesets"><h2>Value sets</h2>
<p class="prose">A required binding allows only the listed concepts; a preferred one lists the built-in concepts and allows any other concept as an escape, as the model does.</p>
<div class="tablewrap stacks"><table><thead><tr><th>Value set</th><th class="n">Concepts</th><th>Binding</th></tr></thead><tbody>${vsRows}</tbody></table></div>
</section>
<section id="residual"><h2>Rules the profiles cannot state</h2>
<p class="prose">The model rules that R4 profiles do not express, with the reason; <code>validate()</code> in the model checks them. "Inherent": R4 FHIRPath cannot state it. "Change": a small change to the model or the codec would bring it inside.</p>
<div class="tablewrap stacks"><table><thead><tr><th>Rule</th><th>What it says</th><th>Why outside</th><th>Kind</th></tr></thead><tbody>${resRows}</tbody></table></div>
</section>
<section id="summaries"><h2>Each profile</h2>${sums}</section>`;
  return { body, files: pub.files, index };
}
