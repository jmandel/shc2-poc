// Builds the closed FHIR R4 profile catalog pages:
//   - /profiles/                     Platform hub featuring all closed-profile codecs (ips-full & cycle-log)
//   - /codecs/ips-full/profiles/     SHC2 IPS closed derivative profiles (28 StructureDefinitions + 10 ValueSets + FSH)
//   - /codecs/cycle-log/profiles/    cycle-log model-generated closed FHIR R4 profiles (38 StructureDefinitions + 22 ValueSets)

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publication, summaryMarkdown, type Summary } from "../codecs/cycle-log/profiles/publish.ts";
import { codecTabs } from "./codecs-page.ts";
import { codeBlock, enhanceCodeBlocks } from "./highlight.ts";
import { esc, page } from "./layout.ts";
import { REPO } from "./nav.ts";
import { PAGE_NAMES } from "./shared/terms.ts";

type Json = any;
const BASE = "https://lab.smarthealth.cards/";
const repo = join(import.meta.dir, "..");

/** A canonical URL as a link relative to codecs/cycle-log/profiles/. */
const local = (url: string) => (url.startsWith(BASE) ? `../../../${url.slice(BASE.length)}` : url);
const anchor = (name: string) => `p-${name.replace(/^cycle-log-/, "")}`;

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
  const md = (s: string) => enhanceCodeBlocks(Bun.markdown.html(s).replace(/<h2>/g, "<h3>").replace(/<\/h2>/g, "</h3>").replace(/<table>/g, '<div class="tablewrap"><table>').replace(/<\/table>/g, "</table></div>"));
  const sums = profiles.map((p) => {
    const s = byName.get(p.name);
    return s ? `<section class="profile" id="${anchor(p.name)}">${md(summaryMarkdown(s))}<p class="note"><a href="${local(p.url)}.json">The profile as JSON</a>, also at its canonical address <a href="${local(p.url)}"><code>${esc(p.url)}</code></a>.</p></section>` : "";
  }).join("");
  const vsRows = (index.valueSets as Json[]).map((v) => {
    const st = [...(strengths.get(v.url) ?? [])];
    return `<tr><th scope="row"><a href="${local(v.url)}.json">${esc(v.title)}</a></th><td data-label="Concepts" class="n">${v.concepts}</td><td data-label="Binding">${st.length ? esc(st.join(", ")) : "not bound"}</td></tr>`;
  }).join("");
  const resRows = (residual as Json[]).map((r) => `<tr><th scope="row"><code>${esc(r.id)}</code></th><td data-label="Rule">${esc(r.rule)}</td><td data-label="Why outside">${esc(r.why)}</td><td data-label="Kind">${esc(r.kind)}</td></tr>`).join("");
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../">${PAGE_NAMES.codecs}</a></li><li><a href="../">cycle-log</a></li><li aria-current="page">${PAGE_NAMES.profiles}</li></ol></nav>
${codecTabs({ name: "cycle-log", active: "profiles", base: "../" })}
<div class="pagehead"><h1>${PAGE_NAMES.profiles}</h1>
<p class="lede">The cycle-log codec's FHIR R4 profiles: what a Bundle may hold to be exactly a card's record. Also see the <a href="../../../profiles/">platform FHIR profiles directory</a>.</p></div>
<section id="contract"><h2>The contract</h2>
<p class="prose">The profiles allow exactly what the <a href="../input-model/">input model</a> can say, and nothing else: every other element, extension and modifier value is forbidden. The Bundle the decoder writes from a card always conforms.</p>
<p class="prose">The profiles are differentials generated from the model (${profiles.length} StructureDefinitions and ${index.valueSets.length} ValueSets); snapshots are not published, as validators build them from the differentials. Each is served at its canonical URL and again with <code>.json</code>. The concepts are in the codec's <a href="../#codesystem">CodeSystem</a>. The index of profiles, value sets and residual rules is <a href="index.json"><code>index.json</code></a>; the summaries below are <a href="summaries.json"><code>summaries.json</code></a>. How the model maps to these profiles is specified in <a href="../mapping/">FHIR mapping</a>.</p>
<p class="prose">To validate Bundles with the HL7 validator against the generated definitions (as the repository does):</p>
${codeBlock("R4_DEFINITIONS=<dir> PUBLISHER_JAR=<jar> SCRATCH=<dir> bun codecs/cycle-log/profiles/validate.ts", "bash")}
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

export interface IpsFullProfilesSummary {
  manifest: {
    codec: string;
    fhirVersion: string;
    baseIg: string;
    baseBundleProfile: string;
    closedBundleProfile: string;
    resourcesDir: string;
    positiveDir: string;
    negativeDir: string;
  };
  profileCount: number;
  valueSetCount: number;
  fshCount: number;
}

interface ParsedSd {
  file: string;
  id: string;
  name: string;
  title: string;
  description: string;
  url: string;
  kind: string;
  type: string;
  baseDefinition: string;
  invariants: { key: string; human: string; expression: string }[];
}

interface ParsedVs {
  file: string;
  id: string;
  title: string;
  description: string;
  url: string;
  conceptCount: number;
}

function ipsProfileGroup(sd: ParsedSd): string {
  if (sd.type === "Bundle" || sd.type === "Composition") return "Document & Composition";
  if (sd.kind === "complex-type") return "Closed Datatypes";
  if (sd.type === "Observation") return "Observations (Results, Vitals, Social History, Pregnancy)";
  return "Clinical Resources";
}

const IPS_GROUP_ORDER = [
  "Document & Composition",
  "Clinical Resources",
  "Observations (Results, Vitals, Social History, Pregnancy)",
  "Closed Datatypes",
];

function shortBaseName(url: string): string {
  const parts = url.split("/");
  return parts[parts.length - 1] ?? url;
}

/**
 * Builds /codecs/ips-full/profiles/ and collects static files to publish under
 * site/dist/codecs/ips-full/profiles/ and at canonical StructureDefinition/ & ValueSet/ URLs.
 */
export function ipsFullProfilesPage(): {
  body: string;
  files: { path: string; text: string }[];
  summary: IpsFullProfilesSummary;
} {
  const profilesDir = join(repo, "codecs/ips-full/profiles");
  const manifestText = readFileSync(join(profilesDir, "profiles.json"), "utf8");
  const manifest = JSON.parse(manifestText) as IpsFullProfilesSummary["manifest"];

  const files: { path: string; text: string }[] = [
    { path: "codecs/ips-full/profiles/profiles.json", text: manifestText },
  ];

  // Publish FSH sources under codecs/ips-full/profiles/input/fsh/
  const fshDir = join(profilesDir, "input/fsh");
  const fshFiles: { name: string; lines: number; bytes: number }[] = [];
  if (existsSync(fshDir)) {
    for (const f of readdirSync(fshDir).filter((x) => x.endsWith(".fsh")).sort()) {
      const text = readFileSync(join(fshDir, f), "utf8");
      files.push({ path: `codecs/ips-full/profiles/input/fsh/${f}`, text });
      fshFiles.push({ name: f, lines: text.split("\n").length, bytes: Buffer.byteLength(text, "utf8") });
    }
  }

  // Publish compiled StructureDefinition & ValueSet JSONs under fsh-generated/resources/ AND canonical URLs
  const resourcesDir = join(profilesDir, manifest.resourcesDir);
  const sds: ParsedSd[] = [];
  const vss: ParsedVs[] = [];
  if (existsSync(resourcesDir)) {
    for (const f of readdirSync(resourcesDir).filter((x) => x.endsWith(".json")).sort()) {
      const text = readFileSync(join(resourcesDir, f), "utf8");
      const json = JSON.parse(text) as Json;
      files.push({ path: `codecs/ips-full/profiles/${manifest.resourcesDir}/${f}`, text });

      if (json.resourceType === "StructureDefinition" && typeof json.id === "string") {
        files.push({ path: `StructureDefinition/${json.id}`, text });
        files.push({ path: `StructureDefinition/${json.id}.json`, text });
        const rootEl = (json.differential?.element ?? []).find((e: Json) => e.id === json.type);
        const invariants = Array.isArray(rootEl?.constraint)
          ? rootEl.constraint.map((c: Json) => ({
              key: String(c.key ?? ""),
              human: String(c.human ?? ""),
              expression: String(c.expression ?? ""),
            }))
          : [];
        sds.push({
          file: f,
          id: json.id,
          name: String(json.name ?? json.id),
          title: String(json.title ?? json.name ?? json.id),
          description: String(json.description ?? ""),
          url: String(json.url ?? `${BASE}StructureDefinition/${json.id}`),
          kind: String(json.kind ?? "resource"),
          type: String(json.type ?? ""),
          baseDefinition: String(json.baseDefinition ?? ""),
          invariants,
        });
      } else if (json.resourceType === "ValueSet" && typeof json.id === "string") {
        files.push({ path: `ValueSet/${json.id}`, text });
        files.push({ path: `ValueSet/${json.id}.json`, text });
        const conceptCount = (json.compose?.include ?? []).reduce(
          (acc: number, inc: Json) => acc + (Array.isArray(inc.concept) ? inc.concept.length : 0),
          0,
        );
        vss.push({
          file: f,
          id: json.id,
          title: String(json.title ?? json.name ?? json.id),
          description: String(json.description ?? ""),
          url: String(json.url ?? `${BASE}ValueSet/${json.id}`),
          conceptCount,
        });
      }
    }
  }

  const bundleSd = sds.find((s) => s.id === "shc2-ips-bundle");
  const bundleInvariants = bundleSd?.invariants ?? [];

  const profileTableRows = IPS_GROUP_ORDER.map((group) => {
    const items = sds
      .filter((sd) => ipsProfileGroup(sd) === group)
      .sort((a, b) => {
        if (a.type === "Bundle") return -1;
        if (b.type === "Bundle") return 1;
        return a.id.localeCompare(b.id);
      });
    if (!items.length) return "";
    const rows = items
      .map(
        (sd) => `<tr>
<th scope="row"><a href="${esc(manifest.resourcesDir)}/${esc(sd.file)}"><code>${esc(sd.id)}</code></a><span class="note" style="display:block;font-weight:400">${esc(sd.title)}</span></th>
<td data-label="Base profile"><code>${esc(shortBaseName(sd.baseDefinition))}</code></td>
<td data-label="Scope">${esc(sd.description)}</td>
<td data-label="Canonical JSON"><a href="../../../StructureDefinition/${esc(sd.id)}.json"><code>StructureDefinition/${esc(sd.id)}.json</code></a></td>
</tr>`,
      )
      .join("\n");
    return `<tr class="group"><th colspan="4" scope="colgroup">${esc(group)} (${items.length})</th></tr>\n${rows}`;
  }).join("\n");

  const vsRows = vss
    .map(
      (vs) => `<tr>
<th scope="row"><a href="${esc(manifest.resourcesDir)}/${esc(vs.file)}"><code>${esc(vs.id)}</code></a><span class="note" style="display:block;font-weight:400">${esc(vs.title)}</span></th>
<td class="n" data-label="Concepts">${vs.conceptCount}</td>
<td data-label="Scope">${esc(vs.description)}</td>
<td data-label="Canonical JSON"><a href="../../../ValueSet/${esc(vs.id)}.json"><code>ValueSet/${esc(vs.id)}.json</code></a></td>
</tr>`,
    )
    .join("\n");

  const fshList = fshFiles
    .map(
      (f) =>
        `<li><a href="input/fsh/${esc(f.name)}"><code>input/fsh/${esc(f.name)}</code></a> <span class="note">(${f.lines} lines · ${(f.bytes / 1024).toFixed(1)} KB)</span></li>`,
    )
    .join("\n");

  const invRows = bundleInvariants
    .map(
      (inv) => `<tr>
<th scope="row"><code>${esc(inv.key)}</code></th>
<td data-label="Requirement">${esc(inv.human)}</td>
<td data-label="FHIRPath"><code>${esc(inv.expression)}</code></td>
</tr>`,
    )
    .join("\n");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../">${PAGE_NAMES.codecs}</a></li><li><a href="../">ips-full</a></li><li aria-current="page">${PAGE_NAMES.profiles}</li></ol></nav>
${codecTabs({ name: "ips-full", active: "profiles", base: "../" })}

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">FSH / SUSHI</span>
<span class="tag">Parent: <code>${esc(manifest.baseIg)}</code></span>
<span class="tag">${sds.length} StructureDefinitions</span>
<span class="tag">${vss.length} ValueSets</span>
</div>
<h1><code>ips-full</code>: Closed Derivative FHIR Profiles</h1>
<p class="lede">Strictly closed derivative FHIR R4 profiles built directly on top of <strong>HL7 IPS 2.0.1</strong> (<code>${esc(manifest.baseIg)}</code>), defining the exact FHIR Document Bundle surface represented losslessly by <code>ips-full.wasm</code>.</p>
<dl class="facts">
<div><dt>Closed Bundle Profile</dt><dd><a href="../../../StructureDefinition/shc2-ips-bundle.json"><code>${esc(manifest.closedBundleProfile)}</code></a></dd></div>
<div><dt>Upstream Base Profile</dt><dd><code>${esc(manifest.baseBundleProfile)}</code> (<code>${esc(manifest.baseIg)}</code>)</dd></div>
<div><dt>Manifest &amp; Sources</dt><dd><a href="profiles.json"><code>profiles.json</code></a> · ${fshFiles.map((f) => `<a href="input/fsh/${esc(f.name)}"><code>${esc(f.name)}</code></a>`).join(" · ")} · <a href="${REPO}/tree/main/codecs/ips-full/profiles">Source on GitHub</a></dd></div>
<div><dt>Directory</dt><dd>Also featured on the <a href="../../../profiles/">platform FHIR profiles directory</a> · see <a href="../../../build/codec/#closed-profiles">closed-profile authoring methodology</a></dd></div>
</dl>
</div>

<section id="contract">
<h2>The closed-profile contract</h2>
<div class="prose">
<p>Any FHIR R4 Document <code>Bundle</code> conforming to <code>${esc(manifest.closedBundleProfile)}</code> is guaranteed to:</p>
<ol class="dense">
<li>Conform simultaneously to upstream HL7 IPS 2.0.1 (<code>${esc(manifest.baseBundleProfile)}</code>).</li>
<li>Project through <a href="../from-bundle.ts.txt"><code>from-bundle.ts</code></a> with <strong>zero <code>clinicalUnmapped[]</code> items</strong> under hybrid opt-in (automatic when <code>Bundle.meta.profile</code> declares <code>shc2-ips-bundle</code>, or via <code>{ strict: true }</code>).</li>
<li>Round-trip cleanly through <code>ips-full.wasm</code> (<code>shc_encode</code> → <code>shc_decode</code>) and validate against both <code>Shc2IpsBundle</code> (offline <code>-tx n/a</code>) and base <code>Bundle-uv-ips</code> (live <code>tx.fhir.org</code>).</li>
</ol>
<p>Addressing (<code>Resource.id</code> and <code>Bundle.entry.fullUrl</code>) stays open so both external EHR <code>urn:uuid:</code> inputs and decoded <code>resource:N</code> outputs conform identically.</p>
</div>
${codeBlock(
`# 5-stage design-time gate: SUSHI -> Validator >= 7.0 defs -> pos/neg fixtures -> strict fromBundle -> WASM round-trip
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun run profiles:check ips-full

# Full compile + offline + live tx.fhir.org check against base hl7.fhir.uv.ips#2.0.1
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ips-full --compile --tx online`,
  "bash",
  { filename: "Terminal" },
)}
</section>

<section id="invariants">
<h2>Bundle-level closure invariants (${bundleInvariants.length})</h2>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Bundle closure invariants">
<table>
<thead><tr><th>Key</th><th>Requirement</th><th>FHIRPath expression</th></tr></thead>
<tbody>${invRows}</tbody>
</table>
</div>
</section>

<section id="profiles">
<h2>StructureDefinitions (${sds.length})</h2>
<p class="prose">Every differential JSON is published both under <code>fsh-generated/resources/</code> and at its canonical <code>https://lab.smarthealth.cards/StructureDefinition/&lt;id&gt;</code> (and <code>.json</code>) URL:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="SHC2 IPS closed StructureDefinitions">
<table class="profiles">
<thead><tr><th>Profile ID</th><th>Upstream base</th><th>Scope</th><th>Canonical JSON</th></tr></thead>
<tbody>${profileTableRows}</tbody>
</table>
</div>
</section>

<section id="valuesets">
<h2>Closed ValueSets (${vss.length})</h2>
<p class="prose">Every clinical status and verification ValueSet excludes <code>entered-in-error</code> so retracted records are never silently carried onto patient QR cards:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="SHC2 IPS closed ValueSets">
<table>
<thead><tr><th>ValueSet ID</th><th class="n">Concepts</th><th>Scope</th><th>Canonical JSON</th></tr></thead>
<tbody>${vsRows}</tbody>
</table>
</div>
</section>

<section id="fsh-sources">
<h2>FSH source files (${fshFiles.length})</h2>
<ul class="dense prose">
${fshList}
</ul>
</section>`;

  return {
    body,
    files,
    summary: {
      manifest,
      profileCount: sds.length,
      valueSetCount: vss.length,
      fshCount: fshFiles.length,
    },
  };
}

/**
 * Platform-level /profiles/ directory featuring all codecs that publish closed FHIR R4 profiles
 * (`ips-full` and `cycle-log`), plus links to the authoring methodology and verification harness.
 */
export function profilesHubPage(opts: {
  ipsFull: IpsFullProfilesSummary;
  cycleLog: { profileCount: number; valueSetCount: number };
}): string {
  const { ipsFull, cycleLog } = opts;
  const body = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Closed FHIR Profiles</p>
<h1>Closed FHIR R4 Profiles</h1>
<p class="lede">Machine-checkable closed FHIR R4 profile suites that define the exact FHIR Bundle surface represented losslessly by domain codecs — proving conformance to upstream HL7 Implementation Guides and guaranteeing zero silent clinical data loss.</p>
</div>

<section id="suites">
<h2>Published closed-profile suites (2 codecs)</h2>
<div class="card-grid card-grid-2">
<article class="card-tile">
<h3><a href="../codecs/ips-full/profiles/"><code>ips-full</code> — HL7 IPS 2.0.1 Closed Derivatives</a> <span class="tag">FSH / SUSHI</span></h3>
<p><strong>${ipsFull.profileCount} StructureDefinitions</strong> (${ipsFull.profileCount - 5} resource profiles + 5 closed datatypes) and <strong>${ipsFull.valueSetCount} closed ValueSets</strong> derived directly from <code>${esc(ipsFull.manifest.baseIg)}</code> via FSH.</p>
<ul class="dense">
<li><b>Closed Bundle URL:</b> <a href="../StructureDefinition/shc2-ips-bundle.json"><code>shc2-ips-bundle</code></a></li>
<li><b>Guarantees:</b> <code>contained 0..0</code>, zero unwhitelisted extensions (including primitive extensions), single-patient scope, offline-disjoint Observation slicing, and strict <code>0 clinicalUnmapped[]</code> opt-in via <code>Bundle.meta.profile</code>.</li>
<li><b>Verification:</b> <code>bun run profiles:check ips-full</code> (5-stage SUSHI + HL7 Validator 7.0+ + WASM round-trip).</li>
</ul>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../codecs/ips-full/profiles/">Browse IPS profiles</a> <a class="button small" href="../codecs/ips-full/profiles/profiles.json">profiles.json</a> <a class="button small" href="../codecs/ips-full/">ips-full hub</a></p>
</article>

<article class="card-tile">
<h3><a href="../codecs/cycle-log/profiles/"><code>cycle-log</code> — Model-Generated Closed R4 Profiles</a> <span class="tag">Model-generated</span></h3>
<p><strong>${cycleLog.profileCount} StructureDefinitions</strong> and <strong>${cycleLog.valueSetCount} ValueSets</strong> generated directly from the <code>cycle-log</code> vocabulary and input model alongside <a href="../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log</code></a>.</p>
<ul class="dense">
<li><b>Index:</b> <a href="../codecs/cycle-log/profiles/index.json"><code>codecs/cycle-log/profiles/index.json</code></a></li>
<li><b>Guarantees:</b> Locks every unmodeled element, extension, and modifier to <code>max: "0"</code>, with explicit preferred vs. required ValueSet bindings and documented residual FHIRPath rules.</li>
<li><b>Verification:</b> <code>bun codecs/cycle-log/profiles/validate.ts</code> against HL7 FHIR Validator.</li>
</ul>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../codecs/cycle-log/profiles/">Browse cycle-log profiles</a> <a class="button small" href="../codecs/cycle-log/profiles/index.json">index.json</a> <a class="button small" href="../codecs/cycle-log/">cycle-log hub</a></p>
</article>
</div>
</section>

<section id="methodology">
<h2>How closed derivative profiles work</h2>
<div class="prose">
<p>Closed derivative profiles bridge upstream HL7 FHIR Implementation Guides and compact offline QR codecs without sacrificing interoperability:</p>
<ul class="dense">
<li><b>Strict subset of upstream IGs:</b> Every profile derives via <code>Parent: &lt;UpstreamProfile&gt;</code>, closes open slices (<code>^slicing.rules = #closed</code>), locks unsupported elements to <code>0..0</code>, and seals primitive extensions with a root Bundle FHIRPath invariant — so any conformant Bundle automatically conforms to the upstream HL7 IG too.</li>
<li><b>Hybrid <code>Bundle.meta.profile</code> opt-in:</b> Standard upstream FHIR Bundles continue projecting best-effort with honest <code>clinicalUnmapped[]</code> receipts; declaring the closed Bundle profile URL in <code>Bundle.meta.profile</code> (or passing <code>{ strict: true }</code>) enforces zero dropped clinical fields.</li>
<li><b>Automated 5-stage design-time testing:</b> Every codec declaring <code>codecs/&lt;name&gt;/profiles/profiles.json</code> is verified end-to-end by <code>bun run profiles:check</code> (SUSHI compile → HL7 Validator 7.0+ IG definitions → positive &amp; negative fixtures → strict <code>fromBundle</code> → WASM encode/decode round-trip).</li>
</ul>
<p class="actions"><a class="button primary" href="../build/codec/#closed-profiles">Read the closed-profile methodology</a> <a class="button" href="../codecs/">Browse all codecs</a></p>
</div>
</section>`;

  return page({
    title: `${PAGE_NAMES.profiles}: SMART Health Cards Lab`,
    description: "Closed FHIR R4 derivative profile suites for ips-full (HL7 IPS 2.0.1) and cycle-log, with canonical StructureDefinitions, ValueSets, FSH sources, and design-time validation.",
    current: "codecs",
    root: "../",
    body,
    mainClass: "docpage",
  });
}
