/**
 * codecs-page.ts — builds the platform Codec Directory (/codecs/) and per-codec hub pages
 * (starting with /codecs/cycle-log/). Designed to scale cleanly to 10–100 independent domain
 * codecs without hardcoding domain-specific tools into the global site navigation.
 */
import { esc, num, page } from "./layout.ts";
import { PAGE_NAMES, TERMS } from "./shared/terms.ts";
import { toLinkText } from "../src/transport.ts";
import type { PersonaRow } from "./home.ts";
import type { Doc } from "./docs.ts";

export interface PublishedCodecEntry {
  id: number;
  name: string;
  sha256: string;
  bytes: number;
  summary: string;
  module: string;
  moduleBySha256: string;
  documents: string;
  canonical: boolean;
}

/** The platform Codec Directory & Registry (/codecs/). */
export function codecsDirectoryPage(opts: {
  note: string;
  published: PublishedCodecEntry[];
}): string {
  const { note, published } = opts;
  const cards = published.map((c) => {
    const idHex = `0x${c.id.toString(16).padStart(2, "0")}`;
    return `<article class="card-tile" id="codec-${c.id}">
<h3><a href="${esc(c.name)}/">${esc(c.name)}</a> <span class="tag">Codec #${c.id} · <code>${idHex}</code></span></h3>
<p>${esc(c.summary)}</p>
<div class="tile-meta">
<span><b>WASM:</b> ${num.format(c.bytes)} B</span>
<span><b>Canonical:</b> ${c.canonical ? "Yes" : "No"}</span>
<span><b>SHA-256:</b> <code>${c.sha256.slice(0, 12)}…</code></span>
</div>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="${esc(c.name)}/">Open codec hub</a> <a class="button small" href="../${c.module}" download>WASM</a></p>
</article>`;
  }).join("\n");

  const tableRows = published.map((c) => `<tr>
<th scope="row"><a href="${esc(c.name)}/"><code>${esc(c.name)}</code></a></th>
<td class="n" data-label="ID">${c.id} (<code>0x${c.id.toString(16).padStart(2, "0")}</code>)</td>
<td data-label="Canonical">${c.canonical ? "Yes" : "No"}</td>
<td class="n" data-label="WASM">${num.format(c.bytes)} B</td>
<td data-label="SHA-256"><a href="../${c.moduleBySha256}"><code>${c.sha256.slice(0, 16)}…</code></a></td>
<td data-label="Downloads"><a href="../${c.module}">by id</a> · <a href="../${c.moduleBySha256}">by hash</a></td>
</tr>`).join("\n");

  const body = `<div class="pagehead">
<p class="eyebrow">SHC vNext QR · Codec Registry</p>
<h1>${PAGE_NAMES.codecs}</h1>
<p class="lede">Portable, zero-import WebAssembly codecs that expand dense QR card payloads into standard FHIR R4 Bundles. Each codec owns its own input model, FHIR profiles, wire format, and interactive tools.</p>
<p class="prose">${esc(note)} The machine-readable registry is published at <a href="../registry.json"><code>registry.json</code></a>. Unregistered codecs can also be named directly in a card with a <code>0x00</code> prefix followed by the 32-byte SHA-256 of the WebAssembly module.</p>
</div>

<section id="directory">
<h2>Registered codecs (${published.length})</h2>
<div class="card-grid">${cards}</div>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Registered codecs table">
<table>
<thead><tr><th>Codec</th><th class="n">Registry ID</th><th>Canonical</th><th class="n">Module size</th><th>SHA-256</th><th>Module</th></tr></thead>
<tbody>${tableRows}</tbody>
</table>
</div>
</section>

<section id="viewer-dispatch">
<h2>How codecs plug into viewers</h2>
<div class="prose">
<p>Every QR card starts with its codec reference (a registry ID byte or a 32-byte SHA-256 hash), followed by the codec's binary payload and a 2-byte check. The <a href="../view/">universal viewer</a> unpacks the reference, runs the matching WebAssembly module in a sandbox with zero imports, and receives a standard FHIR R4 Bundle.</p>
<p>Because the right clinical visualization differs completely across domains — a menstrual-cycle calendar looks nothing like a vaccination card, medication list, or lab panel — each codec can register its own specialized viewer plugin. Any codec without a custom UI still opens in the universal viewer's generic FHIR Bundle view.</p>
</div>
</section>

<section id="authoring">
<h2>Adding a new codec</h2>
<div class="prose">
<p>The platform is built for dozens of independent domain codecs. To add one, implement the <a href="../reference/codec-abi/">Codec interface (ABI)</a> (<code>shc_decode</code>, optional <code>shc_encode</code>, zero WASI/host imports, deterministic output, bounded memory), publish its schemas and profiles under <code>codecs/&lt;name&gt;/</code>, and register its module in <a href="../registry.json"><code>registry.json</code></a>.</p>
<p class="actions"><a class="button" href="../reference/codec-abi/">Read the Codec ABI</a> <a class="button" href="../developers/">Developer guide</a></p>
</div>
</section>`;

  return page({
    title: `${PAGE_NAMES.codecs}: SHC vNext QR proof of concept`,
    description: "Directory and registry of portable WebAssembly codecs for SMART Health Cards vNext QR codes.",
    current: "codecs",
    root: "../",
    body,
    mainClass: "docpage",
  });
}

/** The cycle-log codec hub (/codecs/cycle-log/). */
export function cycleLogHubPage(opts: {
  codec: PublishedCodecEntry;
  docs: Doc[];
  rows: PersonaRow[];
  profileCount: number;
  valueSetCount: number;
  codeSystem: { version: string; status: string; description: string; concept: { code: string; display: string; definition?: string }[] };
}): string {
  const { codec, docs, rows, profileCount, valueSetCount, codeSystem } = opts;
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const minCard = Math.min(...rows.map((r) => r.cardBytes));
  const maxCard = Math.max(...rows.map((r) => r.cardBytes));

  const tools = [
    {
      title: "Open in Viewer",
      href: "../../view/#sample=copper-iud",
      desc: "Inspect synthetic cycle-log cards with the specialized clinical view: KPI snapshot, calendar, cycles, BBT, symptoms, medications, and scannable QR.",
      meta: "Codec #1 viewer plugin",
    },
    {
      title: PAGE_NAMES.import,
      href: "import/",
      desc: "Turn period days in a calendar export (.ics) into a cycle-log record, card, and QR code locally in your browser.",
      meta: "Client-side .ics importer",
    },
    {
      title: PAGE_NAMES.lab,
      href: "lab/",
      desc: "Trim span, toggle categories, and watch the real WASM encoder's card size, QR version, and byte breakdown react live.",
      meta: "Interactive budget explorer",
    },
    {
      title: PAGE_NAMES.explain,
      href: "explain/",
      desc: "Take a real cycle-log card apart symbol by symbol, from QR digits and card bytes down to each day's range-coder cost.",
      meta: "Bit-level explainer",
    },
    {
      title: PAGE_NAMES.fit,
      href: "fit/",
      desc: "Lift an arbitrary FHIR R4 Bundle into CycleLog with a per-resource report, and apply omission-only reduction steps to fit a chosen QR version.",
      meta: "Lifter & planner (experimental)",
    },
  ];

  const toolCards = tools.map((t) => `<article class="card-tile">
<h3><a href="${t.href}">${esc(t.title)}</a></h3>
<p>${esc(t.desc)}</p>
<div class="tile-meta"><span>${esc(t.meta)}</span></div>
</article>`).join("\n");

  const relDoc = (outPath: string) => outPath.replace(/^codecs\/cycle-log\//, "");
  const docItems = [
    { href: "input-model/", label: TERMS.inputModel, line: "The JSON model an app writes: uniform dated entry arrays, FHIR Coding, inventory diagram, normative TypeScript types, JSON Schema, and built-in vocabulary tables." },
    { href: "profiles/", label: PAGE_NAMES.profiles, line: `The cycle-log codec's ${profileCount} closed FHIR R4 profiles and ${valueSetCount} value sets, generated directly from the model.` },
    ...docs.filter((d) => d.group === "codec").map((d) => ({ href: relDoc(d.out), label: d.label, line: d.line })),
  ].map((d) => `<div><dt><a href="${d.href}">${esc(d.label)}</a></dt><dd>${esc(d.line)}</dd></div>`).join("\n");

  const sampleRows = rows.map((r) => `<tr>
<th scope="row"><a href="../../view/#sample=${r.name}">${esc(r.name)}</a></th>
<td><a href="examples/${r.name}.model.json">${esc(r.name)}.model.json</a> <span class="note">${num.format(r.modelBytes)} B</span></td>
<td><a href="examples/${r.name}.card.txt">digits</a> · <a href="../../${toLinkText(r.firstBytes, "#").replace(/^#/, "#")}">link</a> <span class="note">${num.format(r.cardBytes)} B</span></td>
<td><a href="examples/${r.name}.fhir.json">${esc(r.name)}.fhir.json</a> <span class="note">${num.format(r.bundleBytes)} B</span></td>
</tr>`).join("\n");

  const concepts = codeSystem.concept.map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.display)}</td><td>${esc(c.definition ?? "")}</td></tr>`).join("\n");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">cycle-log</li></ol></nav>

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Codec #${codec.id} · <code>${idHex}</code></span>
<span class="tag">${codec.canonical ? "Canonical encoding" : "Non-canonical"}</span>
<span class="tag">0 WASM imports · 0 floats</span>
</div>
<h1>cycle-log codec</h1>
<p class="lede">${esc(codec.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM module</span><span class="v">${num.format(codec.bytes)} B</span><span class="d"><a href="../../${codec.module}">codecs/${codec.id}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Card sizes</span><span class="v">${num.format(minCard)}–${num.format(maxCard)} B</span><span class="d">across ${rows.length} ${TERMS.samples}</span></div>
<div class="kpi-tile"><span class="k">FHIR profiles</span><span class="v">${profileCount}</span><span class="d">${valueSetCount} value sets</span></div>
<div class="kpi-tile"><span class="k">Proposed codes</span><span class="v">${codeSystem.concept.length}</span><span class="d"><a href="#codesystem">CodeSystem/cycle-log</a></span></div>
</div>
<dl class="facts">
<div><dt>Registry ID</dt><dd>${codec.id}, written in a card as the single byte <code>${codec.id.toString(16).padStart(2, "0")}</code></dd></div>
<div><dt>SHA-256</dt><dd><code>${codec.sha256}</code> (<a href="../../${codec.moduleBySha256}">download by hash</a>)</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="model.schema.json"><code>model.schema.json</code></a> · <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a> · <a href="examples/minimal-teaching.model.json"><code>minimal-teaching.model.json</code></a></dd></div>
</dl>
</div>

<section id="tools">
<h2>Interactive tools</h2>
<p class="prose">Tools specific to <code>cycle-log</code> — kept here on the codec's hub so the platform navigation stays clean as more codecs are added.</p>
<div class="card-grid">${toolCards}</div>
</section>

<section id="specs">
<h2>Specification &amp; documentation</h2>
<dl class="facts">${docItems}</dl>
</section>

<section id="sample-files">
<h2>Sample records (${rows.length})</h2>
<p class="prose">Each ${TERMS.sample} in three forms: the JSON input model an app writes, the encoded card, and the FHIR R4 Bundle the codec expands it to.</p>
<div class="tablewrap">
<table class="samplefiles">
<thead><tr><th>Record</th><th>Input model</th><th>Card</th><th>FHIR Bundle</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
<p class="note">Also published: <a href="examples/minimal-teaching.model.json">minimal-teaching.model.json</a>, the smallest useful example.</p>
</section>

<section id="codesystem">
<h2>Proposed CodeSystem (${codeSystem.concept.length} concepts)</h2>
<p class="prose">${esc(codeSystem.description)} Version ${esc(codeSystem.version)}, status ${esc(codeSystem.status)}. FHIR JSON: <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a>, also served at its canonical address <a href="../../CodeSystem/cycle-log"><code>CodeSystem/cycle-log</code></a>.</p>
<details>
<summary>Show all ${codeSystem.concept.length} proposed concepts</summary>
<div class="tablewrap" tabindex="0" role="region" aria-label="Proposed concepts">
<table class="concepts"><thead><tr><th>Code</th><th>Display</th><th>Definition</th></tr></thead><tbody>${concepts}</tbody></table>
</div>
</details>
</section>`;

  return page({
    title: "cycle-log codec: SHC vNext QR proof of concept",
    description: "Hub for Codec #1 (cycle-log): interactive tools, JSON input model, FHIR R4 profiles, wire format, CodeSystem, and sample records.",
    current: "codecs",
    root: "../../",
    body,
    mainClass: "docpage",
  });
}
