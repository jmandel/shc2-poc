// Assembles the static site for the proof of concept.
//   bun site/build.ts            writes site/dist/
//
// Needs only Bun: no network, no Rust (the codec modules are committed). Layout:
//   index.html, home.css         the home page (site/home.ts); a scanned "#shc2:/…" link is sent on to view/
//   view/                        the viewer (viewer/build.ts)
//   lab/, explain/               the squeeze lab and the explainer (their build.ts)
//   scan-test/                   the QR scanning test
//   developers/, developers/example/   for developers, and its example running (site/developers.ts)
//   reference/                   the documents, rendered (site/docs.ts), the registry and research notes
//   codecs/cycle-year/…          that codec's documents, rendered
//   registry.json, codecs/<id>.wasm, codecs/sha256/<hex>.wasm, CodeSystem/cycle-year(.json)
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

const root = join(import.meta.dir, "..");
const out = join(import.meta.dir, "dist");
const REPO = "https://github.com/jmandel/shc2-poc";

const write = (path: string, data: string | Uint8Array) => { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), data); };

for (const pkg of ["viewer", "lab", "explain"]) {
  const built = Bun.spawnSync(["bun", "build.ts"], { cwd: join(root, pkg), stdout: "inherit", stderr: "inherit" });
  if (built.exitCode !== 0) throw new Error(`${pkg} build failed`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, ".nojekyll"), "");
cpSync(join(root, "viewer/dist"), join(out, "view"), { recursive: true });
cpSync(join(root, "lab/dist"), join(out, "lab"), { recursive: true });
cpSync(join(root, "explain/dist"), join(out, "explain"), { recursive: true });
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
const codeSystemText = readFileSync(join(root, "codecs/cycle-year/CodeSystem-cycle-year.json"), "utf8");
write("CodeSystem/cycle-year.json", codeSystemText);
write("CodeSystem/cycle-year", codeSystemText); // the exact path of its canonical URL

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
  if (r.doc.group === "codec" && r.doc.out !== "codecs/cycle-year/") crumbs.push(`<a href="${rel(r.doc.out, "codecs/cycle-year/")}">cycle-year codec</a>`);
  if (r.doc.group === "research") crumbs.push(`<a href="${rel(r.doc.out, "reference/")}#research">Research</a>`);
  const toc = tocHtml(r.toc);
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map((c) => `<li>${c}</li>`).join("")}<li aria-current="page">${esc(r.doc.label)}</li></ol></nav>
<header class="doc-head"><h1>${esc(r.title)}</h1>
<p class="meta">Rendered from <a href="${REPO}/blob/main/${r.doc.src}"><code>${esc(r.doc.src)}</code></a> in the repository.</p></header>
<div class="doc${toc ? " has-toc" : ""}">
${toc}
<article class="doc-body">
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
<div><dt>Documents</dt><dd><a href="../../codecs/${c.name}/">${esc(c.name)}</a>: <a href="../../codecs/${c.name}/model/">input model</a>, <a href="../../codecs/${c.name}/mapping/">FHIR mapping</a>, <a href="../../codecs/${c.name}/format/">wire format</a></dd></div>
</dl>`).join("");
  const concepts = (codeSystem.concept as { code: string; display: string; definition?: string }[]).map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.display)}</td><td>${esc(c.definition ?? "")}</td></tr>`).join("");
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">Reference</a></li><li aria-current="page">Codec registry</li></ol></nav>
<div class="pagehead"><h1>Codec registry</h1>
<p class="lede">The codecs a card can name by number. A card's first byte (or bytes) is the registry id; the module with that id turns the rest of the card into FHIR.</p>
<p>${esc(registry.note)} The same list as JSON: <a href="../../registry.json"><code>registry.json</code></a>. A card can also name an unregistered codec by a zero byte and the SHA-256 of its module; <a href="../codec-abi/">the codec interface</a> says what every module must do.</p></div>
<section>${rows}</section>
<section id="codesystem">
<h2>Proposed codes used by cycle-year</h2>
<p class="prose">${esc(codeSystem.description)} ${num.format(codeSystem.concept.length)} concepts, version ${esc(codeSystem.version)}, status ${esc(codeSystem.status)}. As FHIR JSON: <a href="../../CodeSystem/cycle-year.json"><code>CodeSystem/cycle-year.json</code></a>, also at its canonical address <a href="../../CodeSystem/cycle-year"><code>CodeSystem/cycle-year</code></a>.</p>
<div class="tablewrap" tabindex="0" role="region" aria-label="Proposed concepts"><table class="concepts"><thead><tr><th>Code</th><th>Display</th><th>Definition</th></tr></thead><tbody>${concepts}</tbody></table></div>
</section>`;
  write("reference/registry/index.html", page({ title: "Codec registry: SHC vNext QR proof of concept", description: "The registered codecs, their modules and hashes, and the proposed codes cycle-year uses.", current: "reference", root: "../../", body, mainClass: "docpage" }));
}

/* ---- the reference index ---- */
{
  const item = (href: string, label: string, line: string) => `<div><dt><a href="${href}">${esc(label)}</a></dt><dd>${esc(line)}</dd></div>`;
  const group = (g: string) => docs.filter((d) => d.group === g).map((d) => item(rel("reference/", d.out), d.label, d.line)).join("");
  const fontFiles = readdirSync(join(import.meta.dir, "fonts")).filter((f) => f.endsWith(".woff2"));
  const fontBytes = fontFiles.reduce((a, f) => a + statSync(join(import.meta.dir, "fonts", f)).size, 0);
  const body = `<div class="pagehead"><h1>Reference</h1>
<p class="lede">The design documents, the codec's model, mapping and format, the registry, and the raw files this site publishes.</p></div>
<section id="design"><h2>Design</h2><dl class="facts">${group("project")}${item("registry/", "Codec registry", "The registered codecs with their module hashes, and the proposed codes cycle-year uses.")}</dl></section>
<section id="codec"><h2>The cycle-year codec</h2><dl class="facts">${group("codec")}</dl></section>
<section id="research"><h2>Research</h2><dl class="facts">${group("research")}</dl></section>
<section id="files"><h2>Files</h2><dl class="facts">
${item("../registry.json", "registry.json", "The codec registry as JSON: id, name, SHA-256, size, summary and where to get each module.")}
${published.map((c) => item(`../${c.module}`, c.module, `The ${c.name} module by registry id, ${num.format(c.bytes)} bytes. The same bytes are at ${c.moduleBySha256}.`)).join("")}
${item("../CodeSystem/cycle-year.json", "CodeSystem/cycle-year.json", `The proposed concepts as a FHIR CodeSystem (${codeSystem.concept.length} concepts); also served at CodeSystem/cycle-year, its canonical address.`)}
${item("../lib/shc2.js", "lib/shc2.js", "A JavaScript module with digits and bytes, card framing, a codec host and a QR encoder, used by the developer example.")}
${item(REPO, "Source on GitHub", "Everything on this site, the codec's Rust source and the tests, under the MIT licence.")}
</dl></section>
<section id="fonts"><h2>Fonts</h2>
<p class="prose">The pages use Inter, Source Serif 4 and JetBrains Mono, served from this site (${fontFiles.length} files, ${num.format(Math.round(fontBytes / 1024))} KB, Latin subsets from Fontsource), under the SIL Open Font License 1.1: <a href="../fonts/LICENSE-Inter.txt">Inter</a>, <a href="../fonts/LICENSE-SourceSerif4.txt">Source Serif 4</a>, <a href="../fonts/LICENSE-JetBrainsMono.txt">JetBrains Mono</a>. The look follows the SMART Health IT design system as used on smart-health-checkin.org.</p>
</section>`;
  write("reference/index.html", page({ title: "Reference: SHC vNext QR proof of concept", description: "Design documents, the cycle-year codec's model, mapping and format, the codec registry, research notes and the raw files.", current: "reference", root: "../", body, mainClass: "docpage" }));
}

/* ---- every page has its header and footer ---- */
for (const f of ["index.html", "view/index.html", "lab/index.html", "explain/index.html", "scan-test/index.html", "developers/index.html", "reference/index.html"]) {
  const html = readFileSync(join(out, f), "utf8");
  if (html.includes("<!--site-")) throw new Error(`${f}: an unfilled header or footer marker`);
}
if (process.env.SITE_SUMMARY) console.log(JSON.stringify({ home: home.summary, developers: { ...dev.facts, digits: dev.facts.digits.length } }, null, 1));
console.log(`site/dist: home, view/, lab/, explain/, scan-test/, developers/, ${rendered.length} documents, registry (${published.map((c) => `${c.id} ${c.name}`).join(", ")})`);
