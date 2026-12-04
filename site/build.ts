// Assembles the static site for the proof of concept.
//   bun site/build.ts            writes site/dist/
//
// Needs only Bun: no network, no Rust (the codec modules are committed). Layout:
//   index.html, home.css         the home page (site/home.ts); a scanned "#shc2:/…" link is sent on to view/
//   view/                        the viewer (viewer/build.ts)
//   lab/, explain/, import/, fit/  the squeeze lab, the explainer, the calendar import and the fit page (their build.ts)
//   scan-test/                   the QR scanning test
//   developers/, developers/example/   for developers, and its example running (site/developers.ts)
//   reference/                   the documents, rendered (site/docs.ts), the registry and research notes
//   codecs/cycle-log/…          that codec's documents, rendered
//   registry.json, codecs/<id>.wasm, codecs/sha256/<hex>.wasm, CodeSystem/cycle-log(.json)
//   codecs/cycle-log/model.d.ts (+ .txt), model.schema.json, input-model/   the input model
//   codecs/cycle-log/examples/<persona>.{model.json,card.txt,fhir.json}    each sample's three artifacts
//   lib/shc2.js                  the browser library the developer example uses
//   common.css, fonts/           the shared stylesheet and its fonts

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hex, sha256 } from "../src/host.ts";
import { fillChrome } from "./nav.ts";
import { esc, num, page } from "./layout.ts";
import { homePage } from "./home.ts";
import { docList, rel, renderDocs, tocHtml, type Rendered } from "./docs.ts";
import { developerPages } from "./developers.ts";
import { inputModelPage, MODEL_FILES, modelFilesPresent } from "./model-page.ts";
import { bytesToDigits, toLinkText } from "../src/transport.ts";
import { encodeModel, load } from "../codecs/cycle-log/codec-host.ts";
import { pack } from "../src/card.ts";
import { profilesPage } from "./profiles-page.ts";
import { architecturePage } from "./architecture-page.ts";
import { buildLlms } from "./llms.ts";
import { PAGE_NAMES } from "./shared/terms.ts";

const root = join(import.meta.dir, "..");
const out = join(import.meta.dir, "dist");
const REPO = "https://github.com/jmandel/shc2-poc";

const write = (path: string, data: string | Uint8Array) => { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), data); };

for (const pkg of ["viewer", "lab", "explain", "import", "fit"]) {
  const built = Bun.spawnSync(["bun", "build.ts"], { cwd: join(root, pkg), stdout: "inherit", stderr: "inherit" });
  if (built.exitCode !== 0) throw new Error(`${pkg} build failed`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, ".nojekyll"), "");
cpSync(join(root, "viewer/dist"), join(out, "view"), { recursive: true });
cpSync(join(root, "lab/dist"), join(out, "lab"), { recursive: true });
cpSync(join(root, "explain/dist"), join(out, "explain"), { recursive: true });
cpSync(join(root, "import/dist"), join(out, "import"), { recursive: true });
cpSync(join(root, "fit/dist"), join(out, "fit"), { recursive: true });
cpSync(join(import.meta.dir, "common.css"), join(out, "common.css"));
cpSync(join(import.meta.dir, "fonts"), join(out, "fonts"), { recursive: true });
cpSync(join(root, "LICENSE"), join(out, "LICENSE"));

/* ---- registry, modules by id and by hash, the CodeSystem ---- */
const registry = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
const published: { id: number; name: string; sha256: string; bytes: number; summary: string; module: string; moduleBySha256: string; documents: string; canonical: boolean }[] = [];
for (const codec of registry.codecs) {
  const wasm = new Uint8Array(readFileSync(join(root, codec.module)));
  const digest = hex(await sha256(wasm));
  write(`codecs/${codec.id}.wasm`, wasm);
  write(`codecs/sha256/${digest}.wasm`, wasm);
  published.push({ id: codec.id, name: codec.name, sha256: digest, bytes: wasm.length, summary: codec.summary, module: `codecs/${codec.id}.wasm`, moduleBySha256: `codecs/sha256/${digest}.wasm`, documents: `codecs/${codec.name}/`, canonical: !!codec.canonical });
}
write("registry.json", JSON.stringify({ note: registry.note, codecs: published }, null, 2) + "\n");
const codeSystemText = readFileSync(join(root, "codecs/cycle-log/CodeSystem-cycle-log.json"), "utf8");
write("CodeSystem/cycle-log.json", codeSystemText);
write("CodeSystem/cycle-log", codeSystemText); // the exact path of its canonical URL
// the FHIR profiles and value sets, each at its canonical address and with .json, and their page (site/profiles-page.ts)
const profiles = profilesPage();
for (const f of profiles.files) write(f.path, f.text);
write("reference/profiles/index.html", page({ title: `${PAGE_NAMES.profiles}: SHC vNext QR proof of concept`, description: "The cycle-log codec's FHIR R4 profiles, generated from the model: what a Bundle may hold to be exactly a card's record.", current: "reference", root: "../../", body: profiles.body, mainClass: "docpage" }));
const arch = architecturePage({ wasmBytes: published[0]?.bytes ?? 0 });
write("reference/architecture/index.html", page({ title: "Architecture & data flow: SHC vNext QR proof of concept", description: "Diagrams of the input model, lifting, omission-only planning, and the outlier-resilient cycle-log codec.", current: "reference", root: "../../", body: arch.body, mainClass: "docpage" }));

/* ---- the input model: the normative types, the derived schema at its $id path, the examples ---- */
if (!modelFilesPresent()) throw new Error("codecs/cycle-log needs model.d.ts, model.schema.json and examples/minimal-teaching.model.json");
{
  const types = readFileSync(MODEL_FILES.types, "utf8");
  write("codecs/cycle-log/model.d.ts", types);
  write("codecs/cycle-log/model.d.ts.txt", types); // GitHub Pages serves .ts as video/mp2t; this one a browser shows
  const schemaText = readFileSync(MODEL_FILES.schema, "utf8");
  const id = JSON.parse(schemaText).$id as string;
  const prefix = "https://joshuamandel.com/shc2-poc/";
  if (!id.startsWith(prefix)) throw new Error(`the schema's $id ${id} is not under ${prefix}`);
  write(id.slice(prefix.length), schemaText);
  for (const f of readdirSync(MODEL_FILES.examples)) if (f.endsWith(".json") || f.endsWith(".md")) write(`codecs/cycle-log/examples/${f}`, readFileSync(join(MODEL_FILES.examples, f)));
  write("codecs/cycle-log/input-model/index.html", inputModelPage());
}

/* ---- the browser library ---- */
const lib = await Bun.build({ entrypoints: [join(import.meta.dir, "lib.ts")], target: "browser", format: "esm", minify: false });
if (!lib.success) throw new AggregateError(lib.logs, "lib build failed");
write("lib/shc2.js", `// shc2.js: digits, card framing, a codec host and a QR encoder for the SHC vNext QR proof of concept. MIT licence. Source: ${REPO}\n` + (await lib.outputs[0]!.text()));

/* ---- scan test ---- */
const scanTest = await Bun.build({ entrypoints: [join(root, "scan-test/app.ts")], target: "browser", format: "iife", minify: true });
if (!scanTest.success) throw new AggregateError(scanTest.logs, "scan-test build failed");
write("scan-test/app.js", await scanTest.outputs[0]!.text());
write("scan-test/index.html", fillChrome(readFileSync(join(root, "scan-test/index.html"), "utf8"), "scan", "../"));
cpSync(join(root, "scan-test/style.css"), join(out, "scan-test/style.css"));

/* ---- home ---- */
const home = await homePage();
write("index.html", home.html);

/* ---- llms.txt & llms-full.txt ---- */
{
  const { llms, llmsFull } = buildLlms({ published, rows: home.rows });
  write("llms.txt", llms);
  write("llms-full.txt", llmsFull);
}

/* ---- each sample's three artifacts: the model, the card, the FHIR Bundle ---- */
{
  const codec = await load();
  for (const r of home.rows) {
    const file = join(MODEL_FILES.examples, `${r.name}.model.json`);
    if (!existsSync(file)) throw new Error(`no published example model for ${r.name}`);
    const e = encodeModel(codec, readFileSync(file, "utf8"));
    const card = e.status === 0 ? bytesToDigits(pack({ codec: { id: 1 }, input: e.bytes })) : null;
    if (card !== r.digits) throw new Error(`examples/${r.name}.model.json does not encode to the ${r.name} sample's card`);
    write(`codecs/cycle-log/examples/${r.name}.card.txt`, `shc2:/${r.digits}\n`);
    write(`codecs/cycle-log/examples/${r.name}.fhir.json`, r.bundleText);
  }
}
cpSync(join(import.meta.dir, "home.css"), join(out, "home.css"));

/* ---- for developers ---- */
const dev = await developerPages();
write("developers/index.html", dev.index);
write("developers/example/index.html", dev.example);

/* ---- documents ---- */
const docs = docList();
const rendered = renderDocs(docs);
for (const r of rendered) write(`${r.doc.out}index.html`, docPage(r));

function docPage(r: Rendered): string {
  const back = r.doc.out.split("/").filter(Boolean).length;
  const rootRel = "../".repeat(back);
  const crumbs = [`<a href="${rel(r.doc.out, "reference/")}">Reference</a>`];
  if (r.doc.group === "codec" && r.doc.out !== "codecs/cycle-log/") crumbs.push(`<a href="${rel(r.doc.out, "codecs/cycle-log/")}">cycle-log codec</a>`);
  if (r.doc.group === "research") crumbs.push(`<a href="${rel(r.doc.out, "reference/")}#research">Research</a>`);
  // the document's text, and its contents list made from its headings, are the Markdown as written
  const toc = tocHtml(r.toc).replace('<nav class="toc"', '<nav class="toc" data-source="markdown"');
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map((c) => `<li>${c}</li>`).join("")}<li aria-current="page">${esc(r.doc.label)}</li></ol></nav>
<header class="doc-head"><h1>${esc(r.title)}</h1>
<p class="meta">Rendered from <a href="${REPO}/blob/main/${r.doc.src}"><code>${esc(r.doc.src)}</code></a> in the repository.</p></header>
<div class="doc${toc ? " has-toc" : ""}">
${toc}
<article class="doc-body" data-source="markdown">
${r.body}
</article>
</div>`;
  return page({
    title: `${r.title}: SHC vNext QR proof of concept`, description: r.doc.line, current: "reference", root: rootRel, body, mainClass: "docpage",
  }).replace("</body>", `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`);
}

/* ---- the registry, readable ---- */
const codeSystem = JSON.parse(codeSystemText);
{
  const rows = published.map((c) => `<h2 id="codec-${c.id}">${c.id}: ${esc(c.name)}</h2>
<p class="prose">${esc(c.summary)}</p>
<dl class="facts">
<div><dt>Registry id</dt><dd>${c.id}, written in a card as the single byte <code>${c.id.toString(16).padStart(2, "0")}</code></dd></div>
<div><dt>Module</dt><dd><a href="../../${c.module}"><code>${c.module}</code></a>, ${num.format(c.bytes)} bytes</dd></div>
<div><dt>SHA-256</dt><dd><code>${c.sha256}</code></dd></div>
<div><dt>Module by hash</dt><dd><a href="../../${c.moduleBySha256}"><code>codecs/sha256/…</code></a></dd></div>
<div><dt>Canonical</dt><dd>${c.canonical ? "Yes: one encoding per dataset" : "No"}</dd></div>
<div><dt>Documents</dt><dd><a href="../../codecs/${c.name}/">${esc(c.name)}</a>: <a href="../../codecs/${c.name}/input-model/">input model</a>, <a href="../../codecs/${c.name}/mapping/">FHIR mapping</a>, <a href="../../codecs/${c.name}/format/">wire format</a></dd></div>
</dl>`).join("");
  const concepts = (codeSystem.concept as { code: string; display: string; definition?: string }[]).map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.display)}</td><td>${esc(c.definition ?? "")}</td></tr>`).join("");
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Reference</a></li><li aria-current="page">Codec registry</li></ol></nav>
<div class="pagehead"><h1>Codec registry</h1>
<p class="lede">The codecs a card can name by number. A card's first byte (or bytes) is the registry id; the module with that id turns the rest of the card into FHIR.</p>
<p>${esc(registry.note)} The same list as JSON: <a href="../../registry.json"><code>registry.json</code></a>. A card can also name an unregistered codec by a zero byte and the SHA-256 of its module; <a href="../codec-abi/">the codec interface</a> says what every module must do.</p></div>
<section>${rows}</section>
<section id="codesystem">
<h2>Proposed codes used by cycle-log</h2>
<p class="prose">${esc(codeSystem.description)} ${num.format(codeSystem.concept.length)} concepts, version ${esc(codeSystem.version)}, status ${esc(codeSystem.status)}. As FHIR JSON: <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a>, also at its canonical address <a href="../../CodeSystem/cycle-log"><code>CodeSystem/cycle-log</code></a>.</p>
<div class="tablewrap" tabindex="0" role="region" aria-label="Proposed concepts"><table class="concepts"><thead><tr><th>Code</th><th>Display</th><th>Definition</th></tr></thead><tbody>${concepts}</tbody></table></div>
</section>`;
  write("reference/registry/index.html", page({ title: "Codec registry: SHC vNext QR proof of concept", description: "The registered codecs, their modules and hashes, and the proposed codes cycle-log uses.", current: "reference", root: "../../", body, mainClass: "docpage" }));
}

/* ---- the reference index ---- */
{
  const item = (href: string, label: string, line: string) => `<div><dt><a href="${href}">${esc(label)}</a></dt><dd>${esc(line)}</dd></div>`;
  const group = (g: string) => docs.filter((d) => d.group === g).map((d) => item(rel("reference/", d.out), d.label, d.line)).join("");
  const fontFiles = readdirSync(join(import.meta.dir, "fonts")).filter((f) => f.endsWith(".woff2"));
  const fontBytes = fontFiles.reduce((a, f) => a + statSync(join(import.meta.dir, "fonts", f)).size, 0);
  const body = `<div class="pagehead"><h1>Reference</h1>
<p class="lede">The design documents, the codec's model, mapping and format, the registry, and the raw files this site publishes.</p></div>
<section id="design"><h2>Project documents</h2><dl class="facts">${item("architecture/", "Architecture & data flow", "Four diagrams explaining the input model, lifting, omission-only planning, and how the codec packs a tracking window into a QR code.")}${group("project")}${item("registry/", "Codec registry", "The registered codecs with their module hashes, and the proposed codes cycle-log uses.")}${item("profiles/", PAGE_NAMES.profiles, `The cycle-log codec's FHIR R4 profiles (${profiles.index.profiles.length} profiles, ${profiles.index.valueSets.length} value sets), generated from the model: what a Bundle may hold to be exactly a card's record.`)}</dl></section>
<section id="codec"><h2>The cycle-log codec</h2><dl class="facts">${item("../codecs/cycle-log/input-model/", "Input model", "The JSON an app writes: an inventory diagram of what a model carries, the normative TypeScript definition, the derived JSON Schema and a field reference.")}${group("codec")}</dl></section>
<section id="sample-files"><h2>Sample files</h2>
<p class="prose">Each sample record three ways: the input model an app would write, the card the codec makes from it, and the FHIR Bundle the card expands to.</p>
<div class="tablewrap"><table class="samplefiles"><thead><tr><th>Record</th><th>Input model</th><th>Card</th><th>FHIR Bundle</th></tr></thead><tbody>
${home.rows.map((r) => `<tr><th scope="row"><a href="../view/#sample=${r.name}">${esc(r.name)}</a></th><td><a href="../codecs/cycle-log/examples/${r.name}.model.json">${esc(r.name)}.model.json</a> <span class="note">${num.format(r.modelBytes)} bytes</span></td><td><a href="../codecs/cycle-log/examples/${r.name}.card.txt">digits</a> · <a href="../${toLinkText(r.firstBytes, "#").replace(/^#/, "#")}">link form</a> <span class="note">${num.format(r.cardBytes)} bytes</span></td><td><a href="../codecs/cycle-log/examples/${r.name}.fhir.json">${esc(r.name)}.fhir.json</a> <span class="note">${num.format(r.bundleBytes)} bytes</span></td></tr>`).join("")}
</tbody></table></div>
<p class="note">The input models are also in the repository under <code>codecs/cycle-log/examples/</code>, with <a href="../codecs/cycle-log/examples/minimal-teaching.model.json">minimal-teaching.model.json</a>, the smallest useful one.</p></section>
<section id="research"><h2>Research</h2><dl class="facts">${group("research")}</dl></section>
<section id="files"><h2>Files</h2><dl class="facts">
${item("../llms.txt", "llms.txt", "Concise coding-agent integration guide: architecture, WASM ABI, TypeScript snippets, QR budgets, and field cheat sheet.")}
${item("../llms-full.txt", "llms-full.txt", "Single-file bundle of llms.txt plus verbatim model.d.ts, CODEC-ABI.md, PRINCIPLES.md, and LIFT.md for large-context LLMs.")}
${item("../registry.json", "registry.json", "The codec registry as JSON: id, name, SHA-256, size, summary and where to get each module.")}
${published.map((c) => item(`../${c.module}`, c.module, `The ${c.name} module by registry id, ${num.format(c.bytes)} bytes. The same bytes are at ${c.moduleBySha256}.`)).join("")}
${item("../codecs/cycle-log/model.d.ts.txt", "codecs/cycle-log/model.d.ts", "The input model's normative definition, TypeScript types with their documentation.")}
${item("../codecs/cycle-log/model.schema.json", "codecs/cycle-log/model.schema.json", "The input model as JSON Schema 2020-12, derived from the types, served at its $id.")}
${item("../CodeSystem/cycle-log.json", "CodeSystem/cycle-log.json", `The proposed concepts as a FHIR CodeSystem (${codeSystem.concept.length} concepts); also served at CodeSystem/cycle-log, its canonical address.`)}
${item("../lib/shc2.js", "lib/shc2.js", "A JavaScript module with digits and bytes, card framing, a codec host and a QR encoder, used by the developer example.")}
${item(REPO, "Source on GitHub", "Everything on this site, the codec's Rust source and the tests, under the MIT licence.")}
</dl></section>
<section id="fonts"><h2>Fonts</h2>
<p class="prose">The pages use Inter, Source Serif 4 and JetBrains Mono, served from this site (${fontFiles.length} files, ${num.format(Math.round(fontBytes / 1024))} KB, Latin subsets from Fontsource), under the SIL Open Font License 1.1: <a href="../fonts/LICENSE-Inter.txt">Inter</a>, <a href="../fonts/LICENSE-SourceSerif4.txt">Source Serif 4</a>, <a href="../fonts/LICENSE-JetBrainsMono.txt">JetBrains Mono</a>. The look follows the SMART Health IT design system as used on smart-health-checkin.org.</p>
</section>`;
  write("reference/index.html", page({ title: "Reference: SHC vNext QR proof of concept", description: "Design documents, the cycle-log codec's model, mapping and format, the codec registry, research notes and the raw files.", current: "reference", root: "../", body, mainClass: "docpage" }));
}

/* ---- every page has its header and footer ---- */
for (const f of ["index.html", "view/index.html", "import/index.html", "fit/index.html", "codecs/cycle-log/input-model/index.html", "lab/index.html", "explain/index.html", "scan-test/index.html", "developers/index.html", "reference/index.html", "reference/profiles/index.html", "reference/architecture/index.html"]) {
  const html = readFileSync(join(out, f), "utf8");
  if (html.includes("<!--site-")) throw new Error(`${f}: an unfilled header or footer marker`);
}
if (process.env.SITE_SUMMARY) console.log(JSON.stringify({ home: home.summary, developers: { ...dev.facts, digits: dev.facts.digits.length } }, null, 1));
console.log(`site/dist: home, view/, lab/, explain/, fit/, scan-test/, developers/, ${rendered.length} documents, registry (${published.map((c) => `${c.id} ${c.name}`).join(", ")})`);
