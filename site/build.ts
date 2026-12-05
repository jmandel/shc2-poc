// Assembles the static site for the proof of concept.
//   bun site/build.ts            writes site/dist/
//
// Needs only Bun: no network, no Rust (the codec modules are committed). Layout:
//   index.html, home.css         the home page (site/home.ts); a scanned "#shc2:/…" link is sent on to view/
//   view/                        the universal viewer with per-codec renderer plugins (viewer/build.ts)
//   compose/                     interactive Card Composer for Codec #1 + 1A SHLinks + live ML-DSA-65 (compose/build.ts)
//   codecs/                      the platform codec directory & registry (site/codecs-page.ts)
//   codecs/fhir-generic/         Codec #1 hub: universal multi-version FHIR Zstd+dict + 1A SHLink baseline & benchmarks
//   codecs/cycle-log/            Codec #2 hub, plus its tools (import/, lab/, explain/, fit/), profiles/, input-model/, docs, examples/
//   scan-test/                   the QR scanning test
//   developers/, developers/example/   for developers, and its example running (site/developers.ts)
//   reference/                   platform design docs, architecture, ABI, research notes, and raw files
//   registry.json, codecs/<id>.wasm, codecs/sha256/<hex>.wasm, CodeSystem/cycle-log(.json)
//   verify/ml-dsa-65.wasm        policy-pinned 14 KB FIPS 204 ML-DSA-65 verifier (VERIFY-ABI v0.1)
//   verify/ml-dsa-65-demo-signer.wasm, verify/demo-key.jwk.json  browser ML-DSA-65 demo signer for /compose/
//   .well-known/jwks.json, .well-known/shc2-hashes/*.json, demo-shl/*.jwe   live ML-DSA-65 demo issuer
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
import {
  codecsDirectoryPage,
  cycleLogHubPage,
  extensionCodecHubPage,
  fhirGenericHubPage,
  measureFhirGenericSamples,
  renderCodecReadme,
  renderExtensionReadme,
} from "./codecs-page.ts";
import { measureExtensions } from "./extensions.ts";
import { buildDemoIssuer } from "./demo-issuer.ts";
import { buildLlms } from "./llms.ts";
import { PAGE_NAMES } from "./shared/terms.ts";

const root = join(import.meta.dir, "..");
const out = join(import.meta.dir, "dist");
const REPO = "https://github.com/jmandel/shc2-poc";

const write = (path: string, data: string | Uint8Array) => { mkdirSync(dirname(join(out, path)), { recursive: true }); writeFileSync(join(out, path), data); };

for (const pkg of ["viewer", "compose", "lab", "explain", "import", "fit"]) {
  const built = Bun.spawnSync(["bun", "build.ts"], { cwd: join(root, pkg), stdout: "inherit", stderr: "inherit" });
  if (built.exitCode !== 0) throw new Error(`${pkg} build failed`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, ".nojekyll"), "");
writeFileSync(join(out, "CNAME"), "lab.smarthealth.cards\n");
cpSync(join(root, "viewer/dist"), join(out, "view"), { recursive: true });
cpSync(join(root, "compose/dist"), join(out, "compose"), { recursive: true });
cpSync(join(root, "lab/dist"), join(out, "codecs/cycle-log/lab"), { recursive: true });
cpSync(join(root, "explain/dist"), join(out, "codecs/cycle-log/explain"), { recursive: true });
cpSync(join(root, "import/dist"), join(out, "codecs/cycle-log/import"), { recursive: true });
cpSync(join(root, "fit/dist"), join(out, "codecs/cycle-log/fit"), { recursive: true });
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
const fhirGenericPublished = published.find((c) => c.name === "fhir-generic")!;
const cycleLogPublished = published.find((c) => c.name === "cycle-log")!;
write("registry.json", JSON.stringify({ note: registry.note, codecs: published }, null, 2) + "\n");
const codeSystemText = readFileSync(join(root, "codecs/cycle-log/CodeSystem-cycle-log.json"), "utf8");
write("CodeSystem/cycle-log.json", codeSystemText);
write("CodeSystem/cycle-log", codeSystemText); // the exact path of its canonical URL
// the FHIR profiles and value sets, each at its canonical address and with .json, and their page under codecs/cycle-log/profiles/
const profiles = profilesPage();
for (const f of profiles.files) write(f.path, f.text);
write("codecs/cycle-log/profiles/index.html", page({ title: `${PAGE_NAMES.profiles}: cycle-log codec`, description: "The cycle-log codec's FHIR R4 profiles, generated from the model: what a Bundle may hold to be exactly a card's record.", current: "codecs", root: "../../../", body: profiles.body, mainClass: "docpage" }));
const arch = architecturePage({ wasmBytes: cycleLogPublished.bytes });
write("reference/architecture/index.html", page({ title: "Architecture & data flow: SMART Health Cards Lab", description: "Diagrams of the input model, lifting, omission-only planning, and the outlier-resilient cycle-log codec.", current: "reference", root: "../../", body: arch.body, mainClass: "docpage" }));

/* ---- Codec #1 (fhir-generic): model, 112 KiB FHIR dictionary, 5 showcase examples, and hub page ---- */
const fhirGenericMeasured = await measureFhirGenericSamples(fhirGenericPublished.id);
{
  const fgModelDts = readFileSync(join(root, "codecs/fhir-generic/model.d.ts"), "utf8");
  write("codecs/fhir-generic/model.d.ts", fgModelDts);
  write("codecs/fhir-generic/model.d.ts.txt", fgModelDts);
  write("codecs/fhir-generic/fhir112k.dict", new Uint8Array(readFileSync(join(root, "codecs/fhir-generic/fhir112k.dict"))));
  for (const s of fhirGenericMeasured.samples) {
    write(`codecs/fhir-generic/examples/${s.name}.json`, s.origText);
    write(`codecs/fhir-generic/examples/${s.name}.card.txt`, `shc2:/${s.digits}\n`);
    write(`codecs/fhir-generic/examples/${s.name}.fhir.json`, s.decodedText);
  }
  const fgReadmeMd = readFileSync(join(root, "codecs/fhir-generic/README.md"), "utf8");
  const fgReadmeHtml = renderCodecReadme(fgReadmeMd, {
    name: "fhir-generic",
    localFiles: ["fhir112k.dict"],
    wasmHref: `../../${fhirGenericPublished.module}`,
  });
  write(
    "codecs/fhir-generic/index.html",
    fhirGenericHubPage({
      codec: fhirGenericPublished,
      samples: fhirGenericMeasured.samples,
      readmeHtml: fgReadmeHtml,
      brotliBytes: fhirGenericMeasured.brotliBytes,
      dictBytes: fhirGenericMeasured.dictBytes,
    }),
  );
}

/* ---- the input model: the normative types, the derived schema at its $id path, the examples ---- */
if (!modelFilesPresent()) throw new Error("codecs/cycle-log needs model.d.ts, model.schema.json and examples/minimal-teaching.model.json");
{
  const types = readFileSync(MODEL_FILES.types, "utf8");
  write("codecs/cycle-log/model.d.ts", types);
  write("codecs/cycle-log/model.d.ts.txt", types); // GitHub Pages serves .ts as video/mp2t; this one a browser shows
  const schemaText = readFileSync(MODEL_FILES.schema, "utf8");
  const id = JSON.parse(schemaText).$id as string;
  const prefix = "https://lab.smarthealth.cards/";
  if (!id.startsWith(prefix)) throw new Error(`the schema's $id ${id} is not under ${prefix}`);
  write(id.slice(prefix.length), schemaText);
  for (const f of readdirSync(MODEL_FILES.examples)) if (f.endsWith(".json") || f.endsWith(".md")) write(`codecs/cycle-log/examples/${f}`, readFileSync(join(MODEL_FILES.examples, f)));
  write("codecs/cycle-log/input-model/index.html", inputModelPage());
}

/* ---- the browser library ---- */
const lib = await Bun.build({ entrypoints: [join(import.meta.dir, "lib.ts")], target: "browser", format: "esm", minify: false });
if (!lib.success) throw new AggregateError(lib.logs, "lib build failed");
write("lib/shc2.js", `// shc2.js: digits, card framing, a codec host and a QR encoder for the SMART Health Cards Lab. MIT licence. Source: ${REPO}\n` + (await lib.outputs[0]!.text()));

/* ---- scan test ---- */
const scanTest = await Bun.build({ entrypoints: [join(root, "scan-test/app.ts")], target: "browser", format: "iife", minify: true });
if (!scanTest.success) throw new AggregateError(scanTest.logs, "scan-test build failed");
write("scan-test/app.js", await scanTest.outputs[0]!.text());
write("scan-test/index.html", fillChrome(readFileSync(join(root, "scan-test/index.html"), "utf8"), "scan", "../"));
cpSync(join(root, "scan-test/style.css"), join(out, "scan-test/style.css"));

/* ---- SHA-256 content-addressed extension codecs (0x00 || sha256(wasm)) ---- */
const extensions = await measureExtensions();
for (const ext of extensions) {
  write(ext.moduleBySha256, ext.wasmRaw);
  write(ext.moduleLocal, ext.wasmRaw);
  const modelDts = readFileSync(join(root, ext.modelDtsPath), "utf8");
  write(`codecs/${ext.name}/model.d.ts`, modelDts);
  write(`codecs/${ext.name}/model.d.ts.txt`, modelDts);
  for (const s of ext.samples) {
    write(`codecs/${ext.name}/examples/${s.name}.model.json`, s.modelText);
    write(`codecs/${ext.name}/examples/${s.name}.card.txt`, `shc2:/${s.digits}\n`);
    write(`codecs/${ext.name}/examples/${s.name}.fhir.json`, s.bundleText);
  }
  const readmeMd = readFileSync(join(root, ext.readmePath), "utf8");
  const readmeHtml = renderExtensionReadme(readmeMd, ext);
  write(`codecs/${ext.name}/index.html`, extensionCodecHubPage({ ext, readmeHtml }));
}

/* ---- policy-pinned ML-DSA-65 verifier WASM, demo signer WASM & live FIPS 204 Demo Issuer ---- */
const mlDsaVerifierWasm = new Uint8Array(readFileSync(join(root, "verify/ml-dsa-65.wasm")));
const mlDsaVerifierSha256 = hex(await sha256(mlDsaVerifierWasm));
write("verify/ml-dsa-65.wasm", mlDsaVerifierWasm);

const mlDsaDemoSignerWasm = new Uint8Array(readFileSync(join(root, "verify/ml-dsa-65-demo-signer.wasm")));
const mlDsaDemoSignerSha256 = hex(await sha256(mlDsaDemoSignerWasm));
write("verify/ml-dsa-65-demo-signer.wasm", mlDsaDemoSignerWasm);
write("verify/demo-key.jwk.json", readFileSync(join(import.meta.dir, "demo-key.jwk.json"), "utf8"));

const demo = await buildDemoIssuer(extensions);
for (const f of demo.files) write(f.path, f.content);

/* ---- home ---- */
const home = await homePage({ extensions, demo });
write("index.html", home.html);

/* ---- llms.txt & llms-full.txt ---- */
{
  const { llms, llmsFull } = buildLlms({ published, rows: home.rows, extensions, demo });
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
    const card = e.status === 0 ? bytesToDigits(pack({ codec: { id: cycleLogPublished.id }, input: e.bytes })) : null;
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
  const isCodec = r.doc.group === "codec";
  const crumbs = isCodec
    ? [`<a href="${rel(r.doc.out, "codecs/")}">${PAGE_NAMES.codecs}</a>`, `<a href="${rel(r.doc.out, "codecs/cycle-log/")}">cycle-log</a>`]
    : [`<a href="${rel(r.doc.out, "reference/")}">${PAGE_NAMES.reference}</a>`];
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
    title: `${r.title}: SMART Health Cards Lab`, description: r.doc.line, current: isCodec ? "codecs" : "reference", root: rootRel, body, mainClass: "docpage",
  }).replace("</body>", `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`);
}

/* ---- codec directory (/codecs/) and cycle-log hub (/codecs/cycle-log/) ---- */
const codeSystem = JSON.parse(codeSystemText);
write("codecs/index.html", codecsDirectoryPage({ note: registry.note, published, extensions }));
write(
  "codecs/cycle-log/index.html",
  cycleLogHubPage({
    codec: cycleLogPublished,
    docs,
    rows: home.rows,
    profileCount: profiles.index.profiles.length,
    valueSetCount: profiles.index.valueSets.length,
    codeSystem,
  }),
);

/* ---- the reference index (platform-level) ---- */
{
  const item = (href: string, label: string, line: string) => `<div><dt><a href="${href}">${esc(label)}</a></dt><dd>${esc(line)}</dd></div>`;
  const group = (g: string) => docs.filter((d) => d.group === g).map((d) => item(rel("reference/", d.out), d.label, d.line)).join("");
  const docItem = (src: string) => {
    const d = docs.find((x) => x.src === src);
    if (!d) throw new Error(`missing expected platform doc ${src}`);
    return item(rel("reference/", d.out), d.label, d.line);
  };
  const fontFiles = readdirSync(join(import.meta.dir, "fonts")).filter((f) => f.endsWith(".woff2"));
  const fontBytes = fontFiles.reduce((a, f) => a + statSync(join(import.meta.dir, "fonts", f)).size, 0);
  const codecDetail = (c: (typeof published)[number]) =>
    c.name === "fhir-generic"
      ? `${c.summary} Includes wire format, 112 KiB multi-version FHIR dictionary, TypeScript model, and ${fhirGenericMeasured.samples.length} showcase benchmarks.`
      : `${c.summary} Includes input model, FHIR profiles, wire format, tools, and sample files.`;
  const body = `<div class="pagehead"><h1>${PAGE_NAMES.reference}</h1>
<p class="lede">Platform-level specifications for the card format, WebAssembly codec interface, post-quantum signing &amp; SHLinks, architecture, principles, research notes, and machine-readable files.</p></div>
<section id="design"><h2>Platform specification</h2><dl class="facts">${docItem("DESIGN.md")}${docItem("CODEC-ABI.md")}${docItem("SIGNING.md")}${item("architecture/", "Architecture & data flow", "Four diagrams explaining the input model, lifting, omission-only planning, and how a codec packs a dense record into a QR code.")}${docItem("PRINCIPLES.md")}${item("../codecs/", "Codec directory & registry", `Published WebAssembly codecs (${published.length} registered and ${extensions.length} SHA-256 content-addressed extensions), their module hashes, and per-codec hubs.`)}</dl></section>
<section id="codecs"><h2>Per-codec documentation</h2>
<p class="prose">Each codec keeps its own input model, wire format, sample files, and documentation under its hub in the <a href="../codecs/">Codec directory</a>:</p>
<dl class="facts">${published.map((c) => item(`../codecs/${c.name}/`, `Codec #${c.id}: ${c.name}`, codecDetail(c))).join("")}${extensions.map((e) => item(`../codecs/${e.name}/`, `SHA-256 extension: ${e.name} (${e.title})`, `${e.paradigm}. ${e.summary}`)).join("")}</dl></section>
<section id="research"><h2>Research</h2><dl class="facts">${group("research")}</dl></section>
<section id="files"><h2>Platform files</h2><dl class="facts">
${item("../llms.txt", "llms.txt", "Concise coding-agent integration guide: architecture, WASM ABI, TypeScript snippets, QR budgets, SHA-256 extension codecs, and field cheat sheet.")}
${item("../llms-full.txt", "llms-full.txt", "Single-file bundle of llms.txt plus verbatim model.d.ts, CODEC-ABI.md, SIGNING.md, PRINCIPLES.md, and LIFT.md for large-context LLMs.")}
${item("../registry.json", "registry.json", "The codec registry as JSON: id, name, SHA-256, size, summary and where to get each module.")}
${published.map((c) => item(`../${c.module}`, c.module, `The ${c.name} module by registry id, ${num.format(c.bytes)} bytes. The same bytes are at ${c.moduleBySha256}.`)).join("")}
${extensions.map((e) => item(`../${e.moduleBySha256}`, `${e.name}.wasm (by SHA-256)`, `${e.title} WebAssembly extension module, ${num.format(e.wasmBytes)} bytes (SHA-256 ${e.sha256}). Also served at ${e.moduleLocal}.`)).join("")}
${item("../verify/ml-dsa-65.wasm", "verify/ml-dsa-65.wasm", `Policy-pinned VERIFY-ABI v0.1 FIPS 204 ML-DSA-65 verifier WebAssembly module (${num.format(mlDsaVerifierWasm.length)} bytes, zero imports, zero floats, SHA-256 ${mlDsaVerifierSha256}).`)}
${item("../verify/ml-dsa-65-demo-signer.wasm", "verify/ml-dsa-65-demo-signer.wasm", `Browser-side FIPS 204 ML-DSA-65 demo signer WebAssembly module (${num.format(mlDsaDemoSignerWasm.length)} bytes, SHA-256 ${mlDsaDemoSignerSha256}) used by /compose/ alongside verify/demo-key.jwk.json to sign live Mode D and Mode E demo cards.`)}
${item("../.well-known/jwks.json", ".well-known/jwks.json", `Demo issuer FIPS 204 ML-DSA-65 public key (kty: "AKP", kid ${demo.kid}) used to verify live Mode D, Mode E, and Mode F demo cards.`)}
${item("../lib/shc2.js", "lib/shc2.js", "A JavaScript module with digits and bytes, card framing, a codec host and a QR encoder, used by the developer example.")}
${item(REPO, "Source on GitHub", "Everything on this site, the codec's Rust source and the tests, under the MIT licence.")}
</dl></section>
<section id="fonts"><h2>Fonts</h2>
<p class="prose">The pages use Inter, Source Serif 4 and JetBrains Mono, served from this site (${fontFiles.length} files, ${num.format(Math.round(fontBytes / 1024))} KB, Latin subsets from Fontsource), under the SIL Open Font License 1.1: <a href="../fonts/LICENSE-Inter.txt">Inter</a>, <a href="../fonts/LICENSE-SourceSerif4.txt">Source Serif 4</a>, <a href="../fonts/LICENSE-JetBrainsMono.txt">JetBrains Mono</a>. The look follows the SMART Health IT design system as used on smart-health-checkin.org.</p>
</section>`;
  write("reference/index.html", page({ title: `${PAGE_NAMES.reference}: SMART Health Cards Lab`, description: "Platform design documents, architecture diagrams, WebAssembly codec interface, research notes and raw files.", current: "reference", root: "../", body, mainClass: "docpage" }));
}

/* ---- every page has its header and footer ---- */
const chromeCheckPages = new Set([
  "index.html",
  "view/index.html",
  "compose/index.html",
  "codecs/index.html",
  "codecs/fhir-generic/index.html",
  "codecs/cycle-log/index.html",
  "codecs/ips-full/index.html",
  ...extensions.map((e) => `codecs/${e.name}/index.html`),
  "codecs/cycle-log/import/index.html",
  "codecs/cycle-log/fit/index.html",
  "codecs/cycle-log/input-model/index.html",
  "codecs/cycle-log/profiles/index.html",
  "codecs/cycle-log/lab/index.html",
  "codecs/cycle-log/explain/index.html",
  "scan-test/index.html",
  "developers/index.html",
  "reference/index.html",
  "reference/architecture/index.html",
  "reference/signing/index.html",
]);
for (const f of chromeCheckPages) {
  const html = readFileSync(join(out, f), "utf8");
  if (html.includes("<!--site-")) throw new Error(`${f}: an unfilled header or footer marker`);
}
if (process.env.SITE_SUMMARY) console.log(JSON.stringify({ home: home.summary, developers: { ...dev.facts, digits: dev.facts.digits.length } }, null, 1));
console.log(`site/dist: home, view/, compose/, codecs/, codecs/fhir-generic/ (${fhirGenericMeasured.samples.length} samples), codecs/cycle-log/ (+import, lab, explain, fit, profiles, input-model), ${extensions.length} SHA-256 extensions (${extensions.map((e) => e.name).join(", ")}), verify/ml-dsa-65.wasm (${mlDsaVerifierWasm.length} B), verify/ml-dsa-65-demo-signer.wasm (${mlDsaDemoSignerWasm.length} B), demo issuer (${demo.cards.length} cards, ${demo.files.length} files), scan-test/, developers/, ${rendered.length} documents, registry (${published.map((c) => `${c.id} ${c.name}`).join(", ")})`);
