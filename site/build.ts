// Assembles the static site for the proof of concept.
//   bun site/build.ts            writes site/dist/
//
// Needs only Bun: no network, no Rust (the codec modules are committed). Layout:
//   index.html, home.css         the home page (site/home.ts); a scanned "#shc2:/…" link forwards to view/
//   learn/                       walkthroughs (anatomy/, trust/, codecs/) & explanations (security/, decisions/)
//   build/                       role guides (read/, make/, make/example/, issue/, codec/ + authoring guides)
//   spec/                        all 9 normative protocol specs
//   codecs/                      codec directory + uniform hubs, closed profiles & format/mapping docs for all 15 codecs
//   profiles/                    closed FHIR R4 profiles directory across all 14 domain codecs
//   evidence/                    dated research notes, cross-codec measurements, scan-test link, generated sitemap & fonts
//   view/, compose/, scan-test/  interactive tools (URLs unchanged)
//   registry.json, codecs/<id>.wasm, codecs/sha256/<hex>.wasm, CodeSystem/cycle-log(.json)
//   verify/ml-dsa-65.wasm, verify/ml-dsa-65-demo-signer.wasm, verify/demo-key.jwk.json
//   .well-known/jwks.json, .well-known/shc2-hashes/*.json, demo-shl/*.jwe
//   llms.txt, llms-full.txt, lib/shc2.js, common.css, fonts/

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { encodeCodec, hex, sha256 } from "../src/host.ts";
import { fillChrome, REPO, type SitePage } from "./nav.ts";
import { esc, page } from "./layout.ts";
import { homePage } from "./home.ts";
import { docList, rel, renderDocs, tocHtml, type Rendered } from "./docs.ts";
import { learnPages } from "./learn-page.ts";
import { buildPages } from "./build-page.ts";
import { evidencePage } from "./evidence-page.ts";
import { bytesToDigits } from "../src/transport.ts";
import { pack } from "../src/card.ts";
import { stringifyCardContents } from "../codecs/cycle-log/to-bundle.ts";
import { discoverFshProfileCodecs, fshProfilesPage, profilesHubPage } from "./profiles-page.ts";
import {
  codecsDirectoryPage,
  codecTabs,
  cycleLogHubPage,
  extensionCodecHubPage,
  fhirGenericHubPage,
  rawJsonHubPage,
  renderCodecReadme,
  renderExtensionReadme,
  type HashAddressedCodecEntry,
} from "./codecs-page.ts";
import {
  CYCLE_LOG_META,
  loadCodecManifest,
  measureExtensions,
  measureFhirGenericSamples,
} from "../tools/codec-catalog.ts";
import { buildDemoIssuer } from "./demo-issuer.ts";
import { buildLlms } from "./llms.ts";
import { PAGE_NAMES } from "./shared/terms.ts";
import { buildCompose } from "../compose/build.ts";
import { buildViewer } from "../viewer/build.ts";
import { buildLab } from "../lab/build.ts";
import { buildExplain } from "../explain/build.ts";
import { buildImport } from "../import/build.ts";

const root = join(import.meta.dir, "..");
const out = join(import.meta.dir, "dist");
const CANONICAL_BASE = "https://lab.smarthealth.cards/";

const write = (path: string, data: string | Uint8Array) => {
  mkdirSync(dirname(join(out, path)), { recursive: true });
  writeFileSync(join(out, path), data);
};

const publishOptionalCodecFiles = (name: string) => {
  for (const file of ["budget.ts", "from-bundle.ts"] as const) {
    const src = join(root, "codecs", name, file);
    if (existsSync(src)) {
      const content = readFileSync(src, "utf8");
      write(`codecs/${name}/${file}`, content);
      write(`codecs/${name}/${file}.txt`, content);
    }
  }
};

/* ---- shared build context computed once (extensions + demo issuer) ---- */
const extensions = await measureExtensions();
const demo = await buildDemoIssuer(extensions);

await Promise.all([
  buildCompose({ extensions, demoIssuer: demo }),
  buildViewer({ extensions, demoIssuer: demo }),
  buildLab(),
  buildExplain(),
  buildImport(),
]);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, ".nojekyll"), "");
writeFileSync(join(out, "CNAME"), "lab.smarthealth.cards\n");
cpSync(join(root, "viewer/dist"), join(out, "view"), { recursive: true });
cpSync(join(root, "compose/dist"), join(out, "compose"), { recursive: true });
cpSync(join(root, "lab/dist"), join(out, "codecs/cycle-log/lab"), { recursive: true });
cpSync(join(root, "explain/dist"), join(out, "codecs/cycle-log/explain"), { recursive: true });
cpSync(join(root, "import/dist"), join(out, "codecs/cycle-log/import"), { recursive: true });
cpSync(join(import.meta.dir, "common.css"), join(out, "common.css"));
cpSync(join(import.meta.dir, "fonts"), join(out, "fonts"), { recursive: true });
cpSync(join(root, "LICENSE"), join(out, "LICENSE"));

/* ---- registry, modules by id and by hash, the CodeSystem ---- */
const registry = JSON.parse(readFileSync(join(root, "registry.json"), "utf8"));
const published: {
  id: number;
  name: string;
  sha256: string;
  bytes: number;
  summary: string;
  module: string;
  moduleBySha256: string;
  documents: string;
  canonical: boolean;
}[] = [];
for (const codec of registry.codecs) {
  const wasm = new Uint8Array(readFileSync(join(root, codec.module)));
  const digest = hex(await sha256(wasm));
  write(`codecs/${codec.id}.wasm`, wasm);
  write(`codecs/sha256/${digest}.wasm`, wasm);
  published.push({
    id: codec.id,
    name: codec.name,
    sha256: digest,
    bytes: wasm.length,
    summary: codec.summary,
    module: `codecs/${codec.id}.wasm`,
    moduleBySha256: `codecs/sha256/${digest}.wasm`,
    documents: `codecs/${codec.name}/`,
    canonical: !!codec.canonical,
  });
}
const rawJsonPublished = published.find((c) => c.name === "raw-json")!;
const fhirGenericPublished = published.find((c) => c.name === "fhir-generic")!;
write("registry.json", JSON.stringify({ note: registry.note, codecs: published }, null, 2) + "\n");

// cycle-log: hash-addressed canonical domain codec (0x00 || sha256(cycle-log.wasm), no codecs/2.wasm)
const cycleLogWasm = new Uint8Array(readFileSync(join(root, CYCLE_LOG_META.module)));
const cycleLogSha256Bytes = await sha256(cycleLogWasm);
const cycleLogSha256 = hex(cycleLogSha256Bytes);
write(`codecs/sha256/${cycleLogSha256}.wasm`, cycleLogWasm);
write(
  CYCLE_LOG_META.toolsModule,
  new Uint8Array(readFileSync(join(root, CYCLE_LOG_META.toolsModule))),
);
const cycleLogPublished: HashAddressedCodecEntry = {
  name: CYCLE_LOG_META.name,
  title: CYCLE_LOG_META.title,
  paradigm: CYCLE_LOG_META.paradigm,
  sha256: cycleLogSha256,
  bytes: cycleLogWasm.length,
  summary: CYCLE_LOG_META.summary,
  moduleBySha256: `codecs/sha256/${cycleLogSha256}.wasm`,
  documents: CYCLE_LOG_META.documents,
  canonical: CYCLE_LOG_META.canonical,
};
const codeSystemText = readFileSync(join(root, "codecs/cycle-log/CodeSystem-cycle-log.json"), "utf8");
write("CodeSystem/cycle-log.json", codeSystemText);
write("CodeSystem/cycle-log", codeSystemText); // the exact path of its canonical URL

// Closed FHIR R4 profiles and ValueSets for all auto-discovered FSH domain codecs (including cycle-log)
const fshProfileCodecs = discoverFshProfileCodecs();
for (const discovered of fshProfileCodecs) {
  const built = fshProfilesPage(discovered);
  for (const f of built.files) write(f.path, f.text);
  write(
    `codecs/${discovered.codec}/profiles/index.html`,
    page({
      title: `${PAGE_NAMES.profiles}: ${discovered.codec} codec`,
      description: `Closed FHIR R4 profiles for ${discovered.codec} (${discovered.baseIgLabel}): ${discovered.profileCount} StructureDefinitions, ${discovered.valueSetCount} ValueSets, and FSH sources.`,
      current: "codecs",
      root: "../../../",
      body: built.body,
      mainClass: "docpage",
    }),
  );
}
const cycleLogFsh = fshProfileCodecs.find((c) => c.codec === "cycle-log");
if (!cycleLogFsh) {
  throw new Error("Missing FSH closed-profile suite for cycle-log (codecs/cycle-log/profiles/profiles.json)");
}

write(
  "profiles/index.html",
  profilesHubPage({
    fshCodecs: fshProfileCodecs,
  }),
);

/* ---- raw-json: model, minimal example, and hub page ---- */
{
  const rjModelDts = readFileSync(join(root, "codecs/raw-json/model.d.ts"), "utf8");
  write("codecs/raw-json/model.d.ts", rjModelDts);
  write("codecs/raw-json/model.d.ts.txt", rjModelDts);
  const rjSchema = readFileSync(join(root, "codecs/raw-json/model.schema.json"), "utf8");
  write("codecs/raw-json/model.schema.json", rjSchema);
  const rjMinimalText = readFileSync(join(root, "codecs/raw-json/examples/minimal.json"), "utf8");
  const rjMinimalBytes = new TextEncoder().encode(rjMinimalText);
  const rjSampleCard = pack({ codec: { id: rawJsonPublished.id }, input: rjMinimalBytes });
  write("codecs/raw-json/examples/minimal.card.json", rjMinimalText.endsWith("\n") ? rjMinimalText : rjMinimalText + "\n");
  write("codecs/raw-json/examples/minimal.card.txt", `shc2:/${bytesToDigits(rjSampleCard)}\n`);
  const rjReadmeMd = readFileSync(join(root, "codecs/raw-json/README.md"), "utf8");
  const rjReadmeHtml = renderCodecReadme(rjReadmeMd, {
    name: "raw-json",
    localFiles: [],
    wasmHref: `../${rawJsonPublished.id}.wasm`,
  });
  write(
    "codecs/raw-json/index.html",
    await rawJsonHubPage({
      codec: rawJsonPublished,
      readmeHtml: rjReadmeHtml,
      sampleCardRaw: rjSampleCard,
      sampleJsonBytes: rjMinimalBytes.length,
    }),
  );
}

/* ---- fhir-generic: model, 112 KiB FHIR dictionary, showcase examples, and hub page ---- */
const fhirGenericMeasured = await measureFhirGenericSamples(fhirGenericPublished.id);
{
  const fgModelDts = readFileSync(join(root, "codecs/fhir-generic/model.d.ts"), "utf8");
  write("codecs/fhir-generic/model.d.ts", fgModelDts);
  write("codecs/fhir-generic/model.d.ts.txt", fgModelDts);
  const fgSchema = readFileSync(join(root, "codecs/fhir-generic/model.schema.json"), "utf8");
  write("codecs/fhir-generic/model.schema.json", fgSchema);
  publishOptionalCodecFiles("fhir-generic");
  write("codecs/fhir-generic/fhir112k.dict", new Uint8Array(readFileSync(join(root, "codecs/fhir-generic/fhir112k.dict"))));
  for (const s of fhirGenericMeasured.samples) {
    const decodedObj = JSON.parse(s.decodedText);
    const signed = demo.signedSamples[`fhir-generic/${s.name}`];
    write(`codecs/fhir-generic/examples/${s.name}.card.json`, JSON.stringify(decodedObj, null, 2) + "\n");
    write(`codecs/fhir-generic/examples/${s.name}.card.txt`, `shc2:/${signed?.digits ?? s.digits}\n`);
  }
  const fgReadmeMd = readFileSync(join(root, "codecs/fhir-generic/README.md"), "utf8");
  const fgReadmeHtml = renderCodecReadme(fgReadmeMd, {
    name: "fhir-generic",
    localFiles: ["fhir112k.dict"],
    wasmHref: `../${fhirGenericPublished.id}.wasm`,
  });
  write(
    "codecs/fhir-generic/index.html",
    await fhirGenericHubPage({
      codec: fhirGenericPublished,
      samples: fhirGenericMeasured.samples,
      readmeHtml: fgReadmeHtml,
      brotliBytes: fhirGenericMeasured.brotliBytes,
      dictBytes: fhirGenericMeasured.dictBytes,
      signedSamples: demo.signedSamples,
    }),
  );
}

/* ---- cycle-log closed FHIR contract: model.d.ts, derived schema at $id, examples ---- */
const cycleLogDir = join(root, "codecs/cycle-log");
const cycleLogTypesPath = join(cycleLogDir, "model.d.ts");
const cycleLogSchemaPath = join(cycleLogDir, "model.schema.json");
const cycleLogExamplesDir = join(cycleLogDir, "examples");
const cycleLogTeachingPath = join(cycleLogExamplesDir, "minimal-teaching.model.json");

if (!existsSync(cycleLogTypesPath) || !existsSync(cycleLogSchemaPath) || !existsSync(cycleLogTeachingPath)) {
  throw new Error("codecs/cycle-log needs model.d.ts, model.schema.json and examples/minimal-teaching.model.json");
}
{
  const types = readFileSync(cycleLogTypesPath, "utf8");
  write("codecs/cycle-log/model.d.ts", types);
  write("codecs/cycle-log/model.d.ts.txt", types);
  const schemaText = readFileSync(cycleLogSchemaPath, "utf8");
  const id = JSON.parse(schemaText).$id as string;
  const prefix = CANONICAL_BASE;
  if (!id.startsWith(prefix)) throw new Error(`the schema's $id ${id} is not under ${prefix}`);
  write(id.slice(prefix.length), schemaText);
  publishOptionalCodecFiles("cycle-log");
  for (const f of readdirSync(cycleLogExamplesDir)) {
    if (f.endsWith(".json") || f.endsWith(".md")) {
      write(`codecs/cycle-log/examples/${f}`, readFileSync(join(cycleLogExamplesDir, f)));
    }
  }
  write(
    "codecs/cycle-log/examples/minimal-teaching.card.json",
    JSON.stringify(
      JSON.parse(stringifyCardContents(JSON.parse(readFileSync(cycleLogTeachingPath, "utf8")))),
      null,
      2,
    ) + "\n",
  );
}

/* ---- the browser library ---- */
const lib = await Bun.build({ entrypoints: [join(import.meta.dir, "lib.ts")], target: "browser", format: "esm", minify: false });
if (!lib.success) throw new AggregateError(lib.logs, "lib build failed");
write(
  "lib/shc2.js",
  `// shc2.js: digits, card framing, a codec host and a QR encoder for the SMART Health Cards Lab. MIT licence. Source: ${REPO}\n` +
    (await lib.outputs[0]!.text()),
);

/* ---- scan test ---- */
const scanTest = await Bun.build({ entrypoints: [join(root, "scan-test/app.ts")], target: "browser", format: "iife", minify: true });
if (!scanTest.success) throw new AggregateError(scanTest.logs, "scan-test build failed");
write("scan-test/app.js", await scanTest.outputs[0]!.text());
write("scan-test/index.html", fillChrome(readFileSync(join(root, "scan-test/index.html"), "utf8"), "scan", "../"));
cpSync(join(root, "scan-test/style.css"), join(out, "scan-test/style.css"));

/* ---- hash-addressed domain codecs (0x00 || sha256(wasm)) ---- */
for (const ext of extensions) {
  write(ext.moduleBySha256, ext.wasmRaw);
  const modelDts = readFileSync(join(root, ext.modelDtsPath), "utf8");
  write(`codecs/${ext.name}/model.d.ts`, modelDts);
  write(`codecs/${ext.name}/model.d.ts.txt`, modelDts);
  const modelSchema = readFileSync(join(root, `codecs/${ext.name}/model.schema.json`), "utf8");
  write(`codecs/${ext.name}/model.schema.json`, modelSchema);
  publishOptionalCodecFiles(ext.name);
  for (const s of ext.samples) {
    const signed = demo.signedSamples[`${ext.name}/${s.name}`];
    write(`codecs/${ext.name}/examples/${s.name}.card.json`, s.modelText);
    write(`codecs/${ext.name}/examples/${s.name}.card.txt`, `shc2:/${signed?.digits ?? s.digits}\n`);
  }
  const readmeMd = readFileSync(join(root, ext.readmePath), "utf8");
  const readmeHtml = renderExtensionReadme(readmeMd, ext);
  write(
    `codecs/${ext.name}/index.html`,
    await extensionCodecHubPage({ ext, readmeHtml, signedSamples: demo.signedSamples }),
  );
}

/* ---- policy-pinned ML-DSA-65 verifier WASM, demo signer WASM & live FIPS 204 Demo Issuer ---- */
const mlDsaVerifierWasm = new Uint8Array(readFileSync(join(root, "verify/ml-dsa-65.wasm")));
const mlDsaVerifierSha256 = hex(await sha256(mlDsaVerifierWasm));
write("verify/ml-dsa-65.wasm", mlDsaVerifierWasm);

const mlDsaDemoSignerWasm = new Uint8Array(readFileSync(join(root, "verify/ml-dsa-65-demo-signer.wasm")));
const mlDsaDemoSignerSha256 = hex(await sha256(mlDsaDemoSignerWasm));
write("verify/ml-dsa-65-demo-signer.wasm", mlDsaDemoSignerWasm);
write("verify/demo-key.jwk.json", readFileSync(join(import.meta.dir, "demo-key.jwk.json"), "utf8"));

for (const f of demo.files) write(f.path, f.content);

/* ---- home ---- */
const home = await homePage({ extensions, demo });
write("index.html", home.html);
cpSync(join(import.meta.dir, "home.css"), join(out, "home.css"));

/* ---- cycle-log sample artifacts (closed card JSON, card digits, FHIR Bundle) ---- */
{
  const codec = await WebAssembly.compile(cycleLogWasm);
  for (const r of home.rows) {
    const file = join(cycleLogExamplesDir, `${r.name}.model.json`);
    if (!existsSync(file)) throw new Error(`no published example model for ${r.name}`);
    const rawExample = JSON.parse(readFileSync(file, "utf8"));
    const encodeText = rawExample.bundle || rawExample.shlink ? JSON.stringify(rawExample) : stringifyCardContents(rawExample);
    const e = await encodeCodec(codec, encodeText);
    const card = bytesToDigits(pack({ codec: { sha256: cycleLogSha256Bytes }, input: e.bytes }));
    if (card !== r.digits) throw new Error(`examples/${r.name}.model.json does not encode to the ${r.name} sample's card`);
    write(`codecs/cycle-log/examples/${r.name}.card.json`, JSON.stringify({ bundle: JSON.parse(r.bundleText) }, null, 2) + "\n");
    write(`codecs/cycle-log/examples/${r.name}.card.txt`, `shc2:/${r.digits}\n`);
  }
}

/* ---- /learn/ walkthroughs ---- */
const learn = await learnPages({ published, cycleLog: cycleLogPublished, rows: home.rows, extensions, demo });
write("learn/index.html", learn.index);
write("learn/anatomy/index.html", learn.anatomy);
write("learn/trust/index.html", learn.trust);
write("learn/codecs/index.html", learn.codecs);

/* ---- /build/ role guides & live example ---- */
const build = await buildPages({ codecCount: published.length + 1 + extensions.length });
write("build/index.html", build.index);
write("build/read/index.html", build.read);
write("build/make/index.html", build.make);
write("build/make/example/index.html", build.makeExample);
write("build/issue/index.html", build.issue);
write("build/codec/index.html", build.codec);

/* ---- rendered Markdown documents (spec/, learn/, codecs/<name>/*, evidence/research/*) ---- */
const docs = docList();
const rendered = renderDocs(docs);
for (const r of rendered) write(`${r.doc.out}index.html`, docPage(r));

function docPage(r: Rendered): string {
  const back = r.doc.out.split("/").filter(Boolean).length;
  const rootRel = "../".repeat(back);
  let current: SitePage = "spec";
  let crumbs: string[];
  let tabsHtml = "";

  if (r.doc.group === "codec" && r.doc.codecName) {
    current = "codecs";
    crumbs = [
      `<a href="${rel(r.doc.out, "codecs/")}">${PAGE_NAMES.codecs}</a>`,
      `<a href="${rel(r.doc.out, `codecs/${r.doc.codecName}/`)}">${esc(r.doc.codecName)}</a>`,
    ];
    if (r.doc.codecTab) {
      tabsHtml = codecTabs({ name: r.doc.codecName, active: r.doc.codecTab, base: "../" });
    }
  } else if ((r.doc.group as string) === "build" || r.doc.out.startsWith("build/")) {
    current = "build";
    crumbs = r.doc.out.startsWith("build/codec/")
      ? [
          `<a href="${rel(r.doc.out, "build/")}">Build</a>`,
          `<a href="${rel(r.doc.out, "build/codec/")}">Write a codec</a>`,
        ]
      : [`<a href="${rel(r.doc.out, "build/")}">Build</a>`];
  } else if (r.doc.group === "learn") {
    current = "learn";
    crumbs = [`<a href="${rel(r.doc.out, "learn/")}">Learn</a>`];
  } else if (r.doc.group === "research") {
    current = "evidence";
    crumbs = [
      `<a href="${rel(r.doc.out, "evidence/")}">Evidence</a>`,
      `<a href="${rel(r.doc.out, "evidence/")}#research">Research</a>`,
    ];
  } else {
    current = "spec";
    crumbs = [`<a href="${rel(r.doc.out, "spec/")}">Spec</a>`];
  }

  const standingBits: string[] = [];
  if (r.doc.standing) standingBits.push(`<span class="tag">${esc(r.doc.standing)}</span>`);

  const toc = tocHtml(r.toc).replace('<nav class="toc"', '<nav class="toc" data-source="markdown"');
  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol>${crumbs.map((c) => `<li>${c}</li>`).join("")}<li aria-current="page">${esc(r.doc.label)}</li></ol></nav>
${tabsHtml}<header class="doc-head">${standingBits.length ? `<div class="spec-standing">${standingBits.join("")}</div>` : ""}<h1>${esc(r.title)}</h1>
<p class="meta">Rendered from <a href="${REPO}/blob/main/${r.doc.src}"><code>${esc(r.doc.src)}</code></a></p></header>
<div class="doc${toc ? " has-toc" : ""}">
${toc}
<article class="doc-body" data-source="markdown">
${r.body}
</article>
</div>`;
  return page({
    title: `${r.title}: SMART Health Cards Lab`,
    description: r.doc.line,
    current,
    root: rootRel,
    body,
    mainClass: "docpage",
  }).replace(
    "</body>",
    `<script>(function(){var t=document.getElementById("toc");if(t&&matchMedia("(max-width: 63.99rem)").matches)t.open=false;})();</script>\n</body>`,
  );
}

/* ---- /spec/index.html ---- */
{
  const normativeSpecs = docs.filter((d) => d.group === "spec");
  const specRows = normativeSpecs
    .map(
      (d) => `<tr>
<th scope="row"><a href="${rel("spec/", d.out)}">${esc(d.label)}</a><span class="note" style="display:block;font-weight:400"><code>${esc(d.src)}</code></span></th>
<td data-label="Standing"><span class="tag">${esc(d.standing ?? "Normative")}</span></td>
<td data-label="Scope">${esc(d.line)}</td>
</tr>`,
    )
    .join("\n");

  const allCodecNames = [...published.map((c) => c.name), cycleLogPublished.name, ...extensions.map((e) => e.name)];
  const codecSpecRows = allCodecNames
    .map((name) => {
      const m = loadCodecManifest(name);
      const addressing = m?.addressing === "registered" ? `Registered (${m.id})` : "Hash-addressed";
      return `<tr>
<th scope="row"><a href="../codecs/${esc(name)}/"><code>${esc(name)}</code></a></th>
<td data-label="Addressing">${addressing}</td>
<td data-label="Wire format"><a href="../codecs/${esc(name)}/format/"><code>FORMAT.md</code></a></td>
<td data-label="FHIR mapping"><a href="../codecs/${esc(name)}/mapping/"><code>MAPPING.md</code></a></td>
<td data-label="Model"><a href="../codecs/${esc(name)}/model.d.ts.txt"><code>model.d.ts</code></a></td>
</tr>`;
    })
    .join("\n");

  const specBody = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Normative Specifications</p>
<h1>Spec</h1>
<p class="lede">Nine normative protocol specifications — one authoritative home per protocol area — paired with executable test vectors and per-codec wire formats.</p>
<p class="actions"><a class="button primary" href="overview/">Start with Overview</a> <a class="button" href="${REPO}/tree/main/spec/vectors">Executable test vectors (GitHub)</a></p>
</div>

<section id="protocol-specs">
<h2>Protocol specifications (${normativeSpecs.length})</h2>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Normative protocol specifications">
<table>
<thead><tr><th>Specification</th><th>Standing</th><th>Scope</th></tr></thead>
<tbody>${specRows}</tbody>
</table>
</div>
</section>

<section id="codec-specs">
<h2>Per-codec normative documents (${allCodecNames.length} codecs)</h2>
<p class="prose">Every codec publishes its normative wire format (<code>FORMAT.md</code>), FHIR mapping (<code>MAPPING.md</code>), and TypeScript card-contents contract (<code>model.d.ts</code>) under its hub:</p>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Per-codec normative documents">
<table>
<thead><tr><th>Codec</th><th>Addressing</th><th>Wire format</th><th>FHIR mapping</th><th>Model</th></tr></thead>
<tbody>${codecSpecRows}</tbody>
</table>
</div>
</section>

<section id="verification">
<h2>Executable verification &amp; design notes</h2>
<dl class="facts">
<div><dt><a href="${REPO}/tree/main/spec/vectors">Protocol test vectors</a></dt><dd>Executable JSON vectors in <code>spec/vectors/</code> verified against the real implementation by <code>bun run docs:check</code>.</dd></div>
<div><dt><a href="../learn/decisions/">Design decisions</a></dt><dd>Goals, non-goals, settled architectural trade-offs, and open questions.</dd></div>
</dl>
</section>`;

  write(
    "spec/index.html",
    page({
      title: "Spec: SMART Health Cards Lab",
      description: "All nine normative protocol specifications, per-codec FORMAT and MAPPING specs, and executable test vectors.",
      current: "spec",
      root: "../",
      body: specBody,
      mainClass: "docpage",
    }),
  );
}

/* ---- codec directory (/codecs/) and cycle-log hub (/codecs/cycle-log/) ---- */
const codeSystem = JSON.parse(codeSystemText);
write(
  "codecs/index.html",
  codecsDirectoryPage({
    note: registry.note,
    published,
    fhirGenericSamples: fhirGenericMeasured.samples,
    cycleLog: cycleLogPublished,
    cycleLogRows: home.rows,
    extensions,
    signedSamples: demo.signedSamples,
  }),
);
write(
  "codecs/cycle-log/index.html",
  await cycleLogHubPage({
    codec: cycleLogPublished,
    docs,
    rows: home.rows,
    profileCount: cycleLogFsh.profileCount,
    valueSetCount: cycleLogFsh.valueSetCount,
    codeSystem,
  }),
);

/* ---- llms.txt & llms-full.txt ---- */
{
  const { llms, llmsFull } = buildLlms({
    published,
    cycleLog: cycleLogPublished,
    rows: home.rows,
    extensions,
    demo,
    fshProfileCodecs,
  });
  write("llms.txt", llms);
  write("llms-full.txt", llmsFull);
}

/* ---- /evidence/index.html (benchmarks, auth byte budget, scan density, WASM audit, research, sitemap, fonts) ---- */
{
  const builtPages: string[] = [];
  const walkHtml = (dir: string) => {
    for (const entry of readdirSync(join(out, dir)).sort()) {
      const p = dir ? `${dir}/${entry}` : entry;
      const full = join(out, p);
      if (statSync(full).isDirectory()) walkHtml(p);
      else if (entry === "index.html") builtPages.push(p.replace(/index\.html$/, ""));
    }
  };
  walkHtml("");
  builtPages.push("evidence/");
  builtPages.sort();

  const fontFileList = readdirSync(join(import.meta.dir, "fonts")).filter((f: string) => f.endsWith(".woff2"));
  const fontBytes = fontFileList.reduce((a: number, f: string) => a + statSync(join(import.meta.dir, "fonts", f)).size, 0);

  write(
    "evidence/index.html",
    await evidencePage({
      published,
      cycleLog: cycleLogPublished,
      cycleLogRows: home.rows,
      fhirGenericSamples: fhirGenericMeasured.samples,
      extensions,
      demo,
      docs,
      builtPages,
      mlDsaVerifier: {
        bytes: mlDsaVerifierWasm.length,
        sha256: mlDsaVerifierSha256,
        wasm: mlDsaVerifierWasm,
      },
      mlDsaDemoSigner: {
        bytes: mlDsaDemoSignerWasm.length,
        sha256: mlDsaDemoSignerSha256,
        wasm: mlDsaDemoSignerWasm,
      },
      codeSystemConceptCount: codeSystem.concept.length,
      profileCount: cycleLogFsh.profileCount,
      valueSetCount: cycleLogFsh.valueSetCount,
      profileSuiteCount: fshProfileCodecs.length,
      fontFiles: fontFileList.length,
      fontBytes,
    }),
  );
}

/* ---- verify every primary page has its header and footer filled ---- */
const chromeCheckPages = new Set([
  "index.html",
  "learn/index.html",
  "learn/anatomy/index.html",
  "learn/trust/index.html",
  "learn/codecs/index.html",
  "learn/security/index.html",
  "learn/decisions/index.html",
  "build/index.html",
  "build/read/index.html",
  "build/make/index.html",
  "build/make/example/index.html",
  "build/issue/index.html",
  "build/codec/index.html",
  "build/codec/making-a-codec/index.html",
  "build/codec/schema-guide/index.html",
  "build/codec/visualization-guide/index.html",
  "spec/index.html",
  "spec/overview/index.html",
  "spec/codec-abi/index.html",
  "spec/auth/index.html",
  "spec/reader/index.html",
  "evidence/index.html",
  "view/index.html",
  "compose/index.html",
  "codecs/index.html",
  "codecs/fhir-generic/index.html",
  "codecs/fhir-generic/format/index.html",
  "codecs/fhir-generic/mapping/index.html",
  "codecs/cycle-log/index.html",
  "codecs/cycle-log/format/index.html",
  "codecs/cycle-log/mapping/index.html",
  "codecs/cycle-log/notes/index.html",
  "codecs/cycle-log/import/index.html",
  ...fshProfileCodecs.map((c) => `codecs/${c.codec}/profiles/index.html`),
  "profiles/index.html",
  "codecs/cycle-log/lab/index.html",
  "codecs/cycle-log/explain/index.html",
  ...extensions.flatMap((e) => [
    `codecs/${e.name}/index.html`,
    `codecs/${e.name}/format/index.html`,
    `codecs/${e.name}/mapping/index.html`,
  ]),
  "scan-test/index.html",
]);
for (const f of chromeCheckPages) {
  const html = readFileSync(join(out, f), "utf8");
  if (html.includes("<!--site-")) throw new Error(`${f}: an unfilled header or footer marker`);
}

if (process.env.SITE_SUMMARY) {
  console.log(JSON.stringify({ home: home.summary, build: { ...build.facts, digits: build.facts.digits.length } }, null, 1));
}
console.log(
  `site/dist: home, learn/, build/ (+4 role guides + live example), spec/ (9 normative), profiles/ (${fshProfileCodecs.length} FSH suites), evidence/, view/, compose/, scan-test/, codecs/ (${published.length} registered + ${1 + extensions.length} hash-addressed, all with uniform hubs + FORMAT/MAPPING), ${rendered.length} markdown docs, demo issuer (${demo.cards.length} cards, ${demo.files.length} files)`,
);
