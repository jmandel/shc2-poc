// Builds the closed FHIR R4 profile catalog pages:
//   - /profiles/                     Platform hub featuring all discovered closed-profile codecs + cycle-log
//   - /codecs/<name>/profiles/       Auto-discovered FSH closed profile suites (StructureDefinitions + ValueSets + FSH)
//   - /codecs/cycle-log/profiles/    cycle-log model-generated closed FHIR R4 profiles

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { publication, summaryMarkdown, type Summary } from "../codecs/cycle-log/profiles/publish.ts";
import { EXTENSION_SPECS, loadCodecManifest } from "../tools/codec-catalog.ts";
import { baseIgList, formatBaseIgLabel, type CodecProfilesManifest } from "../tools/check-profiles.ts";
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

export interface ParsedStructureDefinition {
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

export interface ParsedValueSet {
  file: string;
  id: string;
  title: string;
  description: string;
  url: string;
  conceptCount: number;
}

export interface FshSourceFile {
  name: string;
  lines: number;
  bytes: number;
  text: string;
}

export interface DiscoveredFshProfileCodec {
  codec: string;
  codecTitle: string;
  profilesDir: string;
  manifestText: string;
  manifest: CodecProfilesManifest;
  baseIgs: string[];
  baseIgLabel: string;
  bundleType: string;
  hasFromBundle: boolean;
  fshFiles: FshSourceFile[];
  structureDefinitions: ParsedStructureDefinition[];
  valueSets: ParsedValueSet[];
  bundleSd: ParsedStructureDefinition | null;
  closedBundleId: string;
  profileCount: number;
  resourceProfileCount: number;
  datatypeProfileCount: number;
  valueSetCount: number;
  fshCount: number;
  resourceFiles: { file: string; text: string; json: Json }[];
}

function shortBaseName(url: string): string {
  const parts = url.split("/");
  return parts[parts.length - 1] ?? url;
}

function codecDisplayTitle(codec: string): string {
  const spec = EXTENSION_SPECS.find((s) => s.name === codec);
  if (spec) return spec.title;
  if (codec === "cycle-log") return "Menstrual Cycle & Health Log";
  if (codec === "fhir-generic") return "Universal FHIR Bundle";
  return codec;
}

/**
 * Auto-discovers every codec with `codecs/<name>/profiles/profiles.json`, reading its
 * manifest, `input/fsh/*.fsh` sources, and compiled `fsh-generated/resources/*.json`
 * StructureDefinitions & ValueSets, sorted deterministically by codec name.
 */
export function discoverFshProfileCodecs(rootDir: string = repo): DiscoveredFshProfileCodec[] {
  const codecsDir = join(rootDir, "codecs");
  if (!existsSync(codecsDir)) return [];

  const discovered: DiscoveredFshProfileCodec[] = [];
  for (const name of readdirSync(codecsDir).sort()) {
    const profilesDir = join(codecsDir, name, "profiles");
    const manifestPath = join(profilesDir, "profiles.json");
    if (!existsSync(manifestPath)) continue;

    const manifestText = readFileSync(manifestPath, "utf8");
    const manifest = JSON.parse(manifestText) as CodecProfilesManifest;
    const codec = manifest.codec || name;
    const baseIgs = baseIgList(manifest);
    const baseIgLabel = formatBaseIgLabel(manifest);

    const fshDir = join(profilesDir, "input/fsh");
    const fshFiles: FshSourceFile[] = [];
    if (existsSync(fshDir)) {
      for (const f of readdirSync(fshDir).filter((x) => x.endsWith(".fsh")).sort()) {
        const text = readFileSync(join(fshDir, f), "utf8");
        fshFiles.push({
          name: f,
          lines: text.split("\n").length,
          bytes: Buffer.byteLength(text, "utf8"),
          text,
        });
      }
    }

    const resourcesDir = join(profilesDir, manifest.resourcesDir);
    const structureDefinitions: ParsedStructureDefinition[] = [];
    const valueSets: ParsedValueSet[] = [];
    const resourceFiles: { file: string; text: string; json: Json }[] = [];

    if (existsSync(resourcesDir)) {
      for (const f of readdirSync(resourcesDir).filter((x) => x.endsWith(".json")).sort()) {
        const text = readFileSync(join(resourcesDir, f), "utf8");
        const json = JSON.parse(text) as Json;
        resourceFiles.push({ file: f, text, json });

        if (json.resourceType === "StructureDefinition" && typeof json.id === "string") {
          const rootEl = (json.differential?.element ?? []).find((e: Json) => e.id === json.type);
          const invariants = Array.isArray(rootEl?.constraint)
            ? rootEl.constraint.map((c: Json) => ({
                key: String(c.key ?? ""),
                human: String(c.human ?? ""),
                expression: String(c.expression ?? ""),
              }))
            : [];
          structureDefinitions.push({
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
          const conceptCount = (json.compose?.include ?? []).reduce(
            (acc: number, inc: Json) => acc + (Array.isArray(inc.concept) ? inc.concept.length : 0),
            0,
          );
          valueSets.push({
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

    const bundleSd =
      structureDefinitions.find((s) => s.url === manifest.closedBundleProfile) ??
      structureDefinitions.find((s) => s.type === "Bundle") ??
      null;
    const closedBundleId = bundleSd?.id ?? shortBaseName(manifest.closedBundleProfile);
    const codecMeta = loadCodecManifest(codec);
    const bundleType = manifest.expectedBundleType ?? codecMeta?.bundleType ?? "collection";
    const hasFromBundle = existsSync(join(codecsDir, codec, "from-bundle.ts"));
    const datatypeProfileCount = structureDefinitions.filter((sd) => sd.kind === "complex-type").length;

    discovered.push({
      codec,
      codecTitle: codecDisplayTitle(codec),
      profilesDir,
      manifestText,
      manifest,
      baseIgs,
      baseIgLabel,
      bundleType,
      hasFromBundle,
      fshFiles,
      structureDefinitions,
      valueSets,
      bundleSd,
      closedBundleId,
      profileCount: structureDefinitions.length,
      resourceProfileCount: structureDefinitions.length - datatypeProfileCount,
      datatypeProfileCount,
      valueSetCount: valueSets.length,
      fshCount: fshFiles.length,
      resourceFiles,
    });
  }

  return discovered.sort((a, b) => a.codec.localeCompare(b.codec));
}

function fshProfileGroup(sd: ParsedStructureDefinition, hasComposition: boolean): string {
  if (sd.type === "Bundle" || sd.type === "Composition") {
    return hasComposition ? "Document & Composition" : "Bundle";
  }
  if (sd.kind === "complex-type") return "Closed Datatypes";
  if (sd.type === "Observation") return "Observations";
  return "Clinical Resources";
}

function bundleKindLabel(bundleType: string): string {
  if (bundleType === "document") return "Document Bundle";
  if (bundleType === "collection") return "Collection Bundle";
  return `${bundleType} Bundle`;
}

/**
 * Builds `/codecs/<name>/profiles/` and collects static files to publish under
 * `site/dist/codecs/<name>/profiles/` and at canonical `StructureDefinition/` & `ValueSet/` URLs.
 */
export function fshProfilesPage(discovered: DiscoveredFshProfileCodec): {
  body: string;
  files: { path: string; text: string }[];
  summary: DiscoveredFshProfileCodec;
} {
  const {
    codec,
    manifestText,
    manifest,
    baseIgs,
    baseIgLabel,
    bundleType,
    hasFromBundle,
    fshFiles,
    structureDefinitions: sds,
    valueSets: vss,
    bundleSd,
    closedBundleId,
    resourceFiles,
  } = discovered;

  const files: { path: string; text: string }[] = [
    { path: `codecs/${codec}/profiles/profiles.json`, text: manifestText },
  ];

  for (const f of fshFiles) {
    files.push({ path: `codecs/${codec}/profiles/input/fsh/${f.name}`, text: f.text });
  }

  for (const rf of resourceFiles) {
    files.push({ path: `codecs/${codec}/profiles/${manifest.resourcesDir}/${rf.file}`, text: rf.text });
    if (rf.json.resourceType === "StructureDefinition" && typeof rf.json.id === "string") {
      files.push({ path: `StructureDefinition/${rf.json.id}`, text: rf.text });
      files.push({ path: `StructureDefinition/${rf.json.id}.json`, text: rf.text });
    } else if (rf.json.resourceType === "ValueSet" && typeof rf.json.id === "string") {
      files.push({ path: `ValueSet/${rf.json.id}`, text: rf.text });
      files.push({ path: `ValueSet/${rf.json.id}.json`, text: rf.text });
    }
  }

  const bundleInvariants = bundleSd?.invariants ?? [];
  const hasComposition = sds.some((sd) => sd.type === "Composition");
  const bundleGroup = hasComposition ? "Document & Composition" : "Bundle";
  const groupOrder = [bundleGroup, "Clinical Resources", "Observations", "Closed Datatypes"];

  const profileTableRows = groupOrder
    .map((group) => {
      const items = sds
        .filter((sd) => fshProfileGroup(sd, hasComposition) === group)
        .sort((a, b) => {
          if (a.type === "Bundle" && b.type !== "Bundle") return -1;
          if (b.type === "Bundle" && a.type !== "Bundle") return 1;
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
    })
    .filter(Boolean)
    .join("\n");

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

  const parentTags =
    baseIgs.length > 0
      ? baseIgs.map((ig) => `<span class="tag">Parent: <code>${esc(ig)}</code></span>`).join("\n")
      : `<span class="tag">Parent: <code>FHIR R4 (${esc(manifest.fhirVersion)})</code></span>`;

  const upstreamFactHtml = manifest.baseBundleProfile
    ? `<code>${esc(manifest.baseBundleProfile)}</code>${baseIgs.length ? ` (${baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(" · ")})` : ""}`
    : baseIgs.length > 0
      ? `${baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(" · ")} (resource profiles on FHIR ${esc(manifest.fhirVersion)} <code>Bundle</code>)`
      : `Base FHIR R4 (<code>${esc(manifest.fhirVersion)}</code>)`;

  const ledeHtml =
    baseIgs.length > 0
      ? `Strictly closed derivative FHIR R4 profiles built directly on top of ${baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(" and ")}, defining the exact FHIR ${esc(bundleKindLabel(bundleType))} surface represented losslessly by <code>${esc(codec)}.wasm</code>.`
      : `Strictly closed FHIR R4 profiles built directly on base FHIR ${esc(manifest.fhirVersion)}, defining the exact FHIR ${esc(bundleKindLabel(bundleType))} surface represented losslessly by <code>${esc(codec)}.wasm</code>.`;

  const upstreamContractItem = manifest.baseBundleProfile
    ? `<li>Conform simultaneously to upstream <code>${esc(manifest.baseBundleProfile)}</code>${baseIgs.length ? ` (${baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(", ")})` : ""}.</li>`
    : baseIgs.length > 0
      ? `<li>Conform simultaneously to FHIR ${esc(manifest.fhirVersion)} and the upstream resource profiles from ${baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(" and ")}.</li>`
      : `<li>Conform cleanly to base FHIR R4 (<code>${esc(manifest.fhirVersion)}</code>) with zero unmodeled elements or unwhitelisted extensions.</li>`;

  const fromBundleContractItem = hasFromBundle
    ? `<li>Project through <a href="../from-bundle.ts.txt"><code>from-bundle.ts</code></a> with <strong>zero <code>clinicalUnmapped[]</code> items</strong> under hybrid opt-in (automatic when <code>Bundle.meta.profile</code> declares <code>${esc(closedBundleId)}</code>, or via <code>{ strict: true }</code>).</li>`
    : `<li>Match the exact FHIR R4 output surface emitted by <code>${esc(codec)}.wasm</code> with zero unmodeled clinical fields.</li>`;

  const onlineValidationTarget = manifest.baseBundleProfile
    ? `base <code>${esc(shortBaseName(manifest.baseBundleProfile))}</code>`
    : baseIgs.length > 0
      ? `upstream ${baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(" + ")}`
      : `base FHIR R4`;

  const invariantsSection = bundleInvariants.length
    ? `\n<section id="invariants">
<h2>Bundle-level closure invariants (${bundleInvariants.length})</h2>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Bundle closure invariants">
<table>
<thead><tr><th>Key</th><th>Requirement</th><th>FHIRPath expression</th></tr></thead>
<tbody>${invRows}</tbody>
</table>
</div>
</section>`
    : "";

  const valueSetsSection = vss.length
    ? `\n<section id="valuesets">
<h2>Closed ValueSets (${vss.length})</h2>
<p class="prose">Closed ValueSets constrain coded bindings to the exact concepts supported by <code>${esc(codec)}.wasm</code> and exclude retracted statuses such as <code>entered-in-error</code>:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="${esc(`${codec} closed ValueSets`)}">
<table>
<thead><tr><th>ValueSet ID</th><th class="n">Concepts</th><th>Scope</th><th>Canonical JSON</th></tr></thead>
<tbody>${vsRows}</tbody>
</table>
</div>
</section>`
    : "";

  const fshSection = fshFiles.length
    ? `\n<section id="fsh-sources">
<h2>FSH source files (${fshFiles.length})</h2>
<ul class="dense prose">
${fshList}
</ul>
</section>`
    : "";

  const fshFactLinks = fshFiles.length
    ? ` · ${fshFiles.map((f) => `<a href="input/fsh/${esc(f.name)}"><code>${esc(f.name)}</code></a>`).join(" · ")}`
    : "";

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../../">${PAGE_NAMES.codecs}</a></li><li><a href="../">${esc(codec)}</a></li><li aria-current="page">${PAGE_NAMES.profiles}</li></ol></nav>
${codecTabs({ name: codec, active: "profiles", base: "../" })}

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">FSH / SUSHI</span>
${parentTags}
<span class="tag">${sds.length} StructureDefinitions</span>${vss.length ? `\n<span class="tag">${vss.length} ValueSets</span>` : ""}
</div>
<h1><code>${esc(codec)}</code>: Closed ${baseIgs.length > 0 ? "Derivative " : ""}FHIR Profiles</h1>
<p class="lede">${ledeHtml}</p>
<dl class="facts">
<div><dt>Closed Bundle Profile</dt><dd><a href="../../../StructureDefinition/${esc(closedBundleId)}.json"><code>${esc(manifest.closedBundleProfile)}</code></a></dd></div>
<div><dt>${manifest.baseBundleProfile ? "Upstream Base Profile" : "Upstream Base"}</dt><dd>${upstreamFactHtml}</dd></div>
<div><dt>Manifest &amp; Sources</dt><dd><a href="profiles.json"><code>profiles.json</code></a>${fshFactLinks} · <a href="${REPO}/tree/main/codecs/${esc(codec)}/profiles">Source on GitHub</a></dd></div>
<div><dt>Directory</dt><dd>Also featured on the <a href="../../../profiles/">platform FHIR profiles directory</a> · see <a href="../../../build/codec/#closed-profiles">closed-profile authoring methodology</a></dd></div>
</dl>
</div>

<section id="contract">
<h2>The closed-profile contract</h2>
<div class="prose">
<p>Any FHIR R4 ${esc(bundleKindLabel(bundleType))} conforming to <code>${esc(manifest.closedBundleProfile)}</code> is guaranteed to:</p>
<ol class="dense">
${upstreamContractItem}
${fromBundleContractItem}
<li>Round-trip cleanly through <code>${esc(codec)}.wasm</code> (<code>shc_encode</code> → <code>shc_decode</code>) and validate against both <code>${esc(bundleSd?.name ?? closedBundleId)}</code> (offline <code>-tx n/a</code>) and ${onlineValidationTarget} (live <code>tx.fhir.org</code>).</li>
</ol>
<p>Addressing (<code>Resource.id</code> and <code>Bundle.entry.fullUrl</code>) stays open so both external EHR <code>urn:uuid:</code> inputs and decoded <code>resource:N</code> outputs conform identically.</p>
</div>
${codeBlock(
`# 5-stage design-time gate: SUSHI -> Validator >= 7.0 defs -> pos/neg fixtures -> strict fromBundle -> WASM round-trip
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun run profiles:check ${codec}

# Full compile + offline + live tx.fhir.org check (${baseIgLabel})
FHIR_VALIDATOR_JAR=/path/to/validator_cli.jar bun tools/check-profiles.ts ${codec} --compile --tx online`,
  "bash",
  { filename: "Terminal" },
)}
</section>${invariantsSection}

<section id="profiles">
<h2>StructureDefinitions (${sds.length})</h2>
<p class="prose">Every differential JSON is published both under <code>${esc(manifest.resourcesDir)}/</code> and at its canonical <code>https://lab.smarthealth.cards/StructureDefinition/&lt;id&gt;</code> (and <code>.json</code>) URL:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="${esc(`${codec} closed StructureDefinitions`)}">
<table class="profiles">
<thead><tr><th>Profile ID</th><th>Upstream base</th><th>Scope</th><th>Canonical JSON</th></tr></thead>
<tbody>${profileTableRows}</tbody>
</table>
</div>
</section>${valueSetsSection}${fshSection}`;

  return {
    body,
    files,
    summary: discovered,
  };
}

/**
 * Platform-level /profiles/ directory featuring all auto-discovered FSH closed-profile codecs
 * alongside `cycle-log`, plus links to the authoring methodology and verification harness.
 */
export function profilesHubPage(opts: {
  fshCodecs: DiscoveredFshProfileCodec[];
  cycleLog?: { profileCount: number; valueSetCount: number };
}): string {
  const { fshCodecs, cycleLog } = opts;
  const includeFallbackCycleLog = Boolean(cycleLog) && !fshCodecs.some((c) => c.codec === "cycle-log");
  const totalSuites = fshCodecs.length + (includeFallbackCycleLog ? 1 : 0);
  const totalProfiles =
    fshCodecs.reduce((sum, c) => sum + c.profileCount, 0) + (includeFallbackCycleLog ? cycleLog!.profileCount : 0);
  const totalValueSets =
    fshCodecs.reduce((sum, c) => sum + c.valueSetCount, 0) + (includeFallbackCycleLog ? cycleLog!.valueSetCount : 0);

  const summaryRows = [
    ...fshCodecs.map((c) => {
      const igBadge =
        c.baseIgs.length > 0
          ? c.baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join("<br>")
          : `<code>FHIR R4 (${esc(c.manifest.fhirVersion)})</code>`;
      return `<tr>
<th scope="row"><a href="../codecs/${esc(c.codec)}/profiles/"><code>${esc(c.codec)}</code></a><span class="note" style="display:block;font-weight:400">${esc(c.codecTitle)}</span></th>
<td data-label="Method"><span class="tag">FSH / SUSHI</span></td>
<td data-label="Upstream IG">${igBadge}</td>
<td class="n" data-label="Profiles">${c.profileCount}</td>
<td class="n" data-label="ValueSets">${c.valueSetCount}</td>
<td data-label="Bundle profile"><a href="../StructureDefinition/${esc(c.closedBundleId)}.json"><code>${esc(c.closedBundleId)}</code></a></td>
<td data-label="Links"><a href="../codecs/${esc(c.codec)}/profiles/">Profiles</a> · <a href="../codecs/${esc(c.codec)}/profiles/profiles.json">manifest</a> · <a href="../codecs/${esc(c.codec)}/">hub</a></td>
</tr>`;
    }),
    ...(includeFallbackCycleLog
      ? [
          `<tr>
<th scope="row"><a href="../codecs/cycle-log/profiles/"><code>cycle-log</code></a><span class="note" style="display:block;font-weight:400">Menstrual Cycle &amp; Health Log</span></th>
<td data-label="Method"><span class="tag">Model-generated</span></td>
<td data-label="Upstream IG"><code>FHIR R4 (4.0.1)</code></td>
<td class="n" data-label="Profiles">${cycleLog!.profileCount}</td>
<td class="n" data-label="ValueSets">${cycleLog!.valueSetCount}</td>
<td data-label="Bundle profile"><a href="../codecs/cycle-log/profiles/index.json"><code>index.json</code></a></td>
<td data-label="Links"><a href="../codecs/cycle-log/profiles/">Profiles</a> · <a href="../codecs/cycle-log/profiles/index.json">index</a> · <a href="../codecs/cycle-log/">hub</a></td>
</tr>`,
        ]
      : []),
  ].join("\n");

  const fshTiles = fshCodecs.map((c) => {
    const breakdown =
      c.datatypeProfileCount > 0
        ? ` (${c.resourceProfileCount} resource profiles + ${c.datatypeProfileCount} closed datatypes)`
        : "";
    const vsText = c.valueSetCount > 0 ? ` and <strong>${c.valueSetCount} closed ValueSets</strong>` : "";
    const baseText =
      c.baseIgs.length > 0
        ? `derived directly from ${c.baseIgs.map((ig) => `<code>${esc(ig)}</code>`).join(" + ")} via FSH`
        : `authored in FSH directly on base FHIR R4 (<code>${esc(c.manifest.fhirVersion)}</code>)`;
    const igTag =
      c.baseIgs.length > 0
        ? `<span class="tag">${esc(c.baseIgs.join(" + "))}</span>`
        : `<span class="tag">Base FHIR R4</span>`;
    return `<article class="card-tile">
<h3><a href="../codecs/${esc(c.codec)}/profiles/"><code>${esc(c.codec)}</code> — ${esc(c.codecTitle)}</a> <span class="tag">FSH / SUSHI</span> ${igTag}</h3>
<p><strong>${c.profileCount} StructureDefinitions</strong>${breakdown}${vsText}, ${baseText}.</p>
<ul class="dense">
<li><b>Closed Bundle URL:</b> <a href="../StructureDefinition/${esc(c.closedBundleId)}.json"><code>${esc(c.closedBundleId)}</code></a></li>
<li><b>Bundle type:</b> <code>${esc(c.bundleType)}</code> · ${c.hasFromBundle ? "Strict <code>fromBundle({ strict: true })</code> opt-in verified" : "Round-trip verified against WASM decoder output"}.</li>
<li><b>Verification:</b> <code>bun run profiles:check ${esc(c.codec)}</code> (SUSHI + HL7 Validator 7.0+ + WASM round-trip).</li>
</ul>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../codecs/${esc(c.codec)}/profiles/">Browse profiles</a> <a class="button small" href="../codecs/${esc(c.codec)}/profiles/profiles.json">profiles.json</a> <a class="button small" href="../codecs/${esc(c.codec)}/">${esc(c.codec)} hub</a></p>
</article>`;
  });

  const cycleLogTile = includeFallbackCycleLog
    ? `<article class="card-tile">
<h3><a href="../codecs/cycle-log/profiles/"><code>cycle-log</code> — Menstrual Cycle &amp; Health Log</a> <span class="tag">Model-generated</span> <span class="tag">Base FHIR R4</span></h3>
<p><strong>${cycleLog!.profileCount} StructureDefinitions</strong> and <strong>${cycleLog!.valueSetCount} ValueSets</strong> generated directly from the <code>cycle-log</code> vocabulary and input model alongside <a href="../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log</code></a>.</p>
<ul class="dense">
<li><b>Index:</b> <a href="../codecs/cycle-log/profiles/index.json"><code>codecs/cycle-log/profiles/index.json</code></a></li>
<li><b>Guarantees:</b> Locks every unmodeled element, extension, and modifier to <code>max: "0"</code>, with explicit preferred vs. required ValueSet bindings and documented residual FHIRPath rules.</li>
<li><b>Verification:</b> <code>bun codecs/cycle-log/profiles/validate.ts</code> against HL7 FHIR Validator.</li>
</ul>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../codecs/cycle-log/profiles/">Browse profiles</a> <a class="button small" href="../codecs/cycle-log/profiles/index.json">index.json</a> <a class="button small" href="../codecs/cycle-log/">cycle-log hub</a></p>
</article>`
    : "";

  const suiteNames = [...fshCodecs.map((c) => c.codec), ...(includeFallbackCycleLog ? ["cycle-log"] : [])].join(", ");
  const kpiMethodDetail = includeFallbackCycleLog
    ? `${fshCodecs.length} FSH / SUSHI · 1 model-generated`
    : `${fshCodecs.length} FSH / SUSHI (all domain codecs)`;

  const body = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Closed FHIR Profiles</p>
<h1>Closed FHIR R4 Profiles</h1>
<p class="lede">Machine-checkable closed FHIR R4 profile suites that define the exact FHIR Bundle surface represented losslessly by domain codecs — proving conformance to upstream HL7 Implementation Guides and guaranteeing zero silent clinical data loss.</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">Profile suites</span><span class="v">${totalSuites}</span><span class="d">${kpiMethodDetail}</span></div>
<div class="kpi-tile"><span class="k">StructureDefinitions</span><span class="v">${totalProfiles}</span><span class="d">canonical <code>/StructureDefinition/*.json</code></span></div>
<div class="kpi-tile"><span class="k">ValueSets</span><span class="v">${totalValueSets}</span><span class="d">canonical <code>/ValueSet/*.json</code></span></div>
</div>
</div>

<section id="suites">
<h2>Published closed-profile suites (${totalSuites} codecs)</h2>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Published closed-profile suites">
<table>
<thead><tr><th>Codec</th><th>Method</th><th>Upstream IG</th><th class="n">Profiles</th><th class="n">ValueSets</th><th>Closed Bundle</th><th>Links</th></tr></thead>
<tbody>${summaryRows}</tbody>
</table>
</div>
<div class="card-grid card-grid-2" style="margin-top:var(--space-5)">
${[...fshTiles, ...(cycleLogTile ? [cycleLogTile] : [])].join("\n")}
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
    description: `Closed FHIR R4 profile suites for ${totalSuites} codecs (${suiteNames}), with ${totalProfiles} canonical StructureDefinitions, ${totalValueSets} ValueSets, FSH sources, and design-time validation.`,
    current: "codecs",
    root: "../",
    body,
    mainClass: "docpage",
  });
}
