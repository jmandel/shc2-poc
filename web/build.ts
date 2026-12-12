#!/usr/bin/env bun
/**
 * web/build.ts — Single unified static site builder for lab.smarthealth.cards.
 *
 * Unifies the entire web application under `web/`:
 *  1. `generateSiteData()` (tools/gen-site-data.ts) — computes measurements, demo issuer,
 *     and presets ONCE into `web/generated/*.json`.
 *  2. Native `Bun.build` on idiomatic HTML entrypoints (`compose`, `view`, `explain`,
 *     `lab`, `import`) directly into `web/dist/`.
 *  3. React 19 `renderToStaticMarkup` SSR for static documentation & directory pages.
 *  4. Static asset, WASM, FSH profile, demo-shl, and `llms.txt` publication into `web/dist/`.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stringifyCardContents } from "../codecs/cycle-log/to-bundle.ts";
import { docList, renderDocs } from "./site/docs.ts";
import { buildLlms } from "./site/llms.ts";
import { fillChrome, REPO } from "./site/nav.ts";
import { PAGE_NAMES } from "./site/shared/terms.ts";
import { MERKLE_CODEC_ID, pack } from "../src/card.ts";
import { hex, sha256 } from "../src/host.ts";
import { bytesToDigits } from "../src/transport.ts";
import { cachedMerkleEncode, CYCLE_LOG_META, loadCodecManifest, REPO_ROOT } from "../tools/codec-catalog.ts";
import { generateSiteData } from "../tools/gen-site-data.ts";
import { locateMerkleWasms } from "./site/merkle-packs.ts";
import { buildPages } from "./pages/static/BuildPages.tsx";
import {
  codecsDirectoryPage,
  cycleLogHubPage,
  extensionCodecHubPage,
  fhirGenericHubPage,
  rawHubPage,
  renderCodecReadme,
  renderExtensionReadme,
  type HashAddressedCodecEntry,
} from "./pages/static/CodecsPage.tsx";
import { renderDocPageHtml } from "./pages/static/DocPage.tsx";
import { evidencePage } from "./pages/static/EvidencePage.tsx";
import { homePage } from "./pages/static/HomePage.tsx";
import { learnPages } from "./pages/static/LearnPages.tsx";
import { discoverFshProfileCodecs, fshProfilesPage, profilesHubPage } from "./pages/static/ProfilesPage.tsx";
import { renderSpecIndexHtml } from "./pages/static/SpecIndexPage.tsx";

const OUT = join(REPO_ROOT, "web/dist");
const CANONICAL_BASE = "https://lab.smarthealth.cards/";

const write = (relPath: string, data: string | Uint8Array) => {
  mkdirSync(dirname(join(OUT, relPath)), { recursive: true });
  writeFileSync(join(OUT, relPath), data);
};

const publishOptionalCodecFiles = (name: string) => {
  for (const file of ["budget.ts", "from-bundle.ts"] as const) {
    const src = join(REPO_ROOT, "codecs", name, file);
    if (existsSync(src)) {
      const content = readFileSync(src, "utf8");
      write(`codecs/${name}/${file}`, content);
      write(`codecs/${name}/${file}.txt`, content);
    }
  }
};

/* ---- 1. Shared pure data generation (runs once) ---- */
const siteData = await generateSiteData();
const {
  extensions,
  demoIssuer: demo,
  fhirGenericMeasured,
  cycleLogWasm,
  cycleLogSha256Bytes,
  cycleLogSha256Hex,
  merkleBenchmarks,
  packCatalog,
  packsDir,
} = siteData;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, ".nojekyll"), "");
writeFileSync(join(OUT, "CNAME"), "lab.smarthealth.cards\n");

/* ---- 2. Idiomatic Bun HTML entrypoint builds for all 6 React + Zustand interactive apps ---- */
const INTERACTIVE_APPS: readonly { entry: string; outSubdir: string }[] = [
  { entry: "web/pages/compose/index.html", outSubdir: "compose" },
  { entry: "web/pages/view/index.html", outSubdir: "view" },
  { entry: "web/pages/packs/index.html", outSubdir: "packs/inspector" },
  { entry: "web/pages/import/index.html", outSubdir: "codecs/cycle-log/import" },
];

for (const app of INTERACTIVE_APPS) {
  const built = await Bun.build({
    entrypoints: [join(REPO_ROOT, app.entry)],
    outdir: join(OUT, app.outSubdir),
    minify: true,
    sourcemap: "linked",
    publicPath: "./",
    // Dynamic imports (the Pack inspector's lazy piece decoder and Brotli) become separate chunks.
    splitting: true,
  });
  if (!built.success) {
    throw new AggregateError(built.logs, `${app.entry} build failed`);
  }
}

/* ---- 2b. Static Merkle-v1 MKV1 pack publication (/packs/ & /.well-known/shc2-packs/) + unified WASMs ---- */
const packObjectsDir = join(packsDir, "objects");
const packObjectFiles = readdirSync(packObjectsDir)
  .filter((f) => f.endsWith(".bin"))
  .sort();
for (const file of packObjectFiles) {
  const blob = new Uint8Array(readFileSync(join(packObjectsDir, file)));
  write(`packs/${file}`, blob);
  write(`.well-known/shc2-packs/${file}`, blob);
}
const catalogJsonText = readFileSync(join(packsDir, "catalog.json"), "utf8");
write("packs/catalog.json", catalogJsonText);
write(".well-known/shc2-packs/catalog.json", catalogJsonText);

const merkleWasms = locateMerkleWasms();
let publishedMerkleWasms = 0;
for (const [name, srcPath] of [
  ["shc2-merkle-decode.wasm", merkleWasms.decodeWasmPath],
  ["shc2-merkle-encode.wasm", merkleWasms.encodeWasmPath],
] as const) {
  if (srcPath && existsSync(srcPath)) {
    const bytes = new Uint8Array(readFileSync(srcPath));
    write(`wasm/${name}`, bytes);
    write(`packs/${name}`, bytes);
    publishedMerkleWasms++;
    const brPath = `${srcPath}.br`;
    if (existsSync(brPath)) {
      const brBytes = new Uint8Array(readFileSync(brPath));
      write(`wasm/${name}.br`, brBytes);
      write(`packs/${name}.br`, brBytes);
    }
  }
}

/* ---- 3. Shared static assets ---- */
cpSync(join(REPO_ROOT, "web/styles/common.css"), join(OUT, "common.css"));
cpSync(join(REPO_ROOT, "web/styles/fonts"), join(OUT, "fonts"), { recursive: true });
cpSync(join(REPO_ROOT, "LICENSE"), join(OUT, "LICENSE"));

/* ---- 4. Registry, WASM modules (by id & sha256), CodeSystem ---- */
const registry = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8"));
const published: {
  id: number;
  name: string;
  builtin?: boolean;
  sha256: string;
  bytes: number;
  summary: string;
  module: string;
  moduleBySha256: string;
  documents: string;
  canonical: boolean;
}[] = [];

for (const codec of registry.codecs) {
  if (codec.builtin || !codec.module) {
    published.push({
      id: codec.id,
      name: codec.name,
      builtin: true,
      sha256: "",
      bytes: 0,
      summary: codec.summary,
      module: "",
      moduleBySha256: "",
      documents: `codecs/${codec.name}/`,
      canonical: !!codec.canonical,
    });
    continue;
  }
  const wasm = new Uint8Array(readFileSync(join(REPO_ROOT, codec.module)));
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
const rawPublished = published.find((c) => c.name === "raw")!;
const merklePublished = published.find((c) => c.name === "fhir" || c.name === "shc2-merkle") ?? published.find((c) => c.name === "fhir-generic")!;
const fhirGenericPublished = {
  ...merklePublished,
  name: "fhir-generic",
  documents: "codecs/fhir-generic/",
};
write("registry.json", JSON.stringify({ note: registry.note, codecs: published, merkle: registry.merkle }, null, 2) + "\n");

const cycleLogManifestEntry = packCatalog.manifests.find((m) => m.domain === "cycle-log");
const cycleLogPublished: HashAddressedCodecEntry = {
  name: CYCLE_LOG_META.name,
  title: CYCLE_LOG_META.title,
  paradigm: CYCLE_LOG_META.paradigm,
  sha256: cycleLogSha256Hex,
  bytes: cycleLogManifestEntry?.overlayBytes ?? cycleLogWasm.length,
  summary: CYCLE_LOG_META.summary,
  moduleBySha256: `packs/${cycleLogSha256Hex}.bin`,
  documents: CYCLE_LOG_META.documents,
  canonical: CYCLE_LOG_META.canonical,
};
const codeSystemText = readFileSync(join(REPO_ROOT, "codecs/cycle-log/CodeSystem-cycle-log.json"), "utf8");
write("CodeSystem/cycle-log.json", codeSystemText);
write("CodeSystem/cycle-log", codeSystemText);

/* ---- 5. Closed FHIR R4 profiles & ValueSets ---- */
const fshProfileCodecs = discoverFshProfileCodecs();
for (const discovered of fshProfileCodecs) {
  const built = fshProfilesPage(discovered);
  for (const f of built.files) write(f.path, f.text);
  write(`codecs/${discovered.codec}/profiles/index.html`, built.html);
}
const cycleLogFsh = fshProfileCodecs.find((c) => c.codec === "cycle-log");
if (!cycleLogFsh) throw new Error("Missing FSH closed-profile suite for cycle-log");
write("profiles/index.html", profilesHubPage({ fshCodecs: fshProfileCodecs }));

/* ---- 6. Codec hubs & published contracts/examples ---- */
{
  const rawModelDts = readFileSync(join(REPO_ROOT, "codecs/raw/model.d.ts"), "utf8");
  write("codecs/raw/model.d.ts", rawModelDts);
  write("codecs/raw/model.d.ts.txt", rawModelDts);
  write("codecs/raw/model.schema.json", readFileSync(join(REPO_ROOT, "codecs/raw/model.schema.json"), "utf8"));
  const rawMinimalText = readFileSync(join(REPO_ROOT, "codecs/raw/examples/minimal.json"), "utf8");
  const rawMinimalBytes = new TextEncoder().encode(rawMinimalText);
  const rawSampleCard = pack({ codec: { id: rawPublished.id }, input: rawMinimalBytes });
  write("codecs/raw/examples/minimal.card.json", rawMinimalText.endsWith("\n") ? rawMinimalText : rawMinimalText + "\n");
  write("codecs/raw/examples/minimal.card.txt", `shc2:/${bytesToDigits(rawSampleCard)}\n`);
  const rawReadmeHtml = renderCodecReadme(readFileSync(join(REPO_ROOT, "codecs/raw/README.md"), "utf8"), {
    name: "raw",
    localFiles: [],
  });
  write(
    "codecs/raw/index.html",
    await rawHubPage({
      codec: rawPublished,
      readmeHtml: rawReadmeHtml,
      sampleCardRaw: rawSampleCard,
      sampleJsonBytes: rawMinimalBytes.length,
    }),
  );
}

{
  const fgModelDts = readFileSync(join(REPO_ROOT, "codecs/fhir-generic/model.d.ts"), "utf8");
  write("codecs/fhir-generic/model.d.ts", fgModelDts);
  write("codecs/fhir-generic/model.d.ts.txt", fgModelDts);
  write("codecs/fhir-generic/model.schema.json", readFileSync(join(REPO_ROOT, "codecs/fhir-generic/model.schema.json"), "utf8"));
  publishOptionalCodecFiles("fhir-generic");
  write("codecs/fhir-generic/fhir112k.dict", new Uint8Array(readFileSync(join(REPO_ROOT, "codecs/fhir-generic/fhir112k.dict"))));
  for (const s of fhirGenericMeasured.samples) {
    const decodedObj = JSON.parse(s.decodedText);
    const signed = demo.signedSamples[`fhir-generic/${s.name}`];
    write(`codecs/fhir-generic/examples/${s.name}.card.json`, JSON.stringify(decodedObj, null, 2) + "\n");
    write(`codecs/fhir-generic/examples/${s.name}.card.txt`, `shc2:/${signed?.digits ?? s.digits}\n`);
  }
  const fgReadmeHtml = renderCodecReadme(readFileSync(join(REPO_ROOT, "codecs/fhir-generic/README.md"), "utf8"), {
    name: "fhir-generic",
    localFiles: ["fhir112k.dict"],
    wasmHref: `../${fhirGenericPublished.id}.wasm`,
  });
  const redirectHtml = (target: string, label: string) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${target}"><link rel="icon" href="data:,"><link rel="canonical" href="${target}"><title>Redirecting to ${label}</title></head><body><p>Moved to <a href="${target}">${label}</a>.</p></body></html>\n`;
  write("codecs/fhir-generic/index.html", redirectHtml("../../packs/", "Packs"));
  // Retired with the cycle-log-only codec they traced; old links land on the cycle-log Pack page.
  write("codecs/cycle-log/lab/index.html", redirectHtml("../", "cycle-log"));
  write("codecs/cycle-log/explain/index.html", redirectHtml("../", "cycle-log"));
}

const cycleLogDir = join(REPO_ROOT, "codecs/cycle-log");
const cycleLogExamplesDir = join(cycleLogDir, "examples");
{
  const types = readFileSync(join(cycleLogDir, "model.d.ts"), "utf8");
  write("codecs/cycle-log/model.d.ts", types);
  write("codecs/cycle-log/model.d.ts.txt", types);
  const schemaText = readFileSync(join(cycleLogDir, "model.schema.json"), "utf8");
  const id = JSON.parse(schemaText).$id as string;
  if (!id.startsWith(CANONICAL_BASE)) throw new Error(`schema $id ${id} not under ${CANONICAL_BASE}`);
  write(id.slice(CANONICAL_BASE.length), schemaText);
  publishOptionalCodecFiles("cycle-log");
  for (const f of readdirSync(cycleLogExamplesDir)) {
    if (f.endsWith(".json") || f.endsWith(".md")) {
      write(`codecs/cycle-log/examples/${f}`, readFileSync(join(cycleLogExamplesDir, f)));
    }
  }
  const teaching = JSON.parse(readFileSync(join(cycleLogExamplesDir, "minimal-teaching.model.json"), "utf8"));
  write(
    "codecs/cycle-log/examples/minimal-teaching.card.json",
    JSON.stringify(JSON.parse(stringifyCardContents(teaching)), null, 2) + "\n",
  );
}

/* ---- 7. Browser library & scan-test ---- */
const lib = await Bun.build({ entrypoints: [join(REPO_ROOT, "web/site/lib.ts")], target: "browser", format: "esm", minify: false });
if (!lib.success) throw new AggregateError(lib.logs, "lib build failed");
write(
  "lib/shc2.js",
  `// shc2.js: digits, card framing, a codec host and a QR encoder for the SMART Health Cards Lab. MIT licence. Source: ${REPO}\n` +
    (await lib.outputs[0]!.text()),
);

const scanTest = await Bun.build({ entrypoints: [join(REPO_ROOT, "scan-test/app.ts")], target: "browser", format: "iife", minify: true });
if (!scanTest.success) throw new AggregateError(scanTest.logs, "scan-test build failed");
write("scan-test/app.js", await scanTest.outputs[0]!.text());
write("scan-test/index.html", fillChrome(readFileSync(join(REPO_ROOT, "scan-test/index.html"), "utf8"), "scan", "../"));
cpSync(join(REPO_ROOT, "scan-test/style.css"), join(OUT, "scan-test/style.css"));

/* ---- 8. Clinical domain hubs + Demo Issuer ---- */
for (const ext of extensions) {
  const modelDts = readFileSync(join(REPO_ROOT, ext.modelDtsPath), "utf8");
  write(`codecs/${ext.name}/model.d.ts`, modelDts);
  write(`codecs/${ext.name}/model.d.ts.txt`, modelDts);
  write(`codecs/${ext.name}/model.schema.json`, readFileSync(join(REPO_ROOT, `codecs/${ext.name}/model.schema.json`), "utf8"));
  publishOptionalCodecFiles(ext.name);
  for (const s of ext.samples) {
    const signed = demo.signedSamples[`${ext.name}/${s.name}`];
    write(`codecs/${ext.name}/examples/${s.name}.card.json`, s.modelText);
    write(`codecs/${ext.name}/examples/${s.name}.card.txt`, `shc2:/${signed?.digits ?? s.digits}\n`);
  }
  const readmeHtml = renderExtensionReadme(readFileSync(join(REPO_ROOT, ext.readmePath), "utf8"), ext);
  write(`codecs/${ext.name}/index.html`, await extensionCodecHubPage({ ext, readmeHtml, signedSamples: demo.signedSamples }));
}

const mlDsaVerifierWasm = new Uint8Array(readFileSync(join(REPO_ROOT, "verify/ml-dsa-65.wasm")));
const mlDsaVerifierSha256 = hex(await sha256(mlDsaVerifierWasm));
write("verify/ml-dsa-65.wasm", mlDsaVerifierWasm);

const mlDsaDemoSignerWasm = new Uint8Array(readFileSync(join(REPO_ROOT, "verify/ml-dsa-65-demo-signer.wasm")));
const mlDsaDemoSignerSha256 = hex(await sha256(mlDsaDemoSignerWasm));
write("verify/ml-dsa-65-demo-signer.wasm", mlDsaDemoSignerWasm);
write("verify/demo-key.jwk.json", readFileSync(join(REPO_ROOT, "web/site/demo-key.jwk.json"), "utf8"));

for (const f of demo.files) write(f.path, f.content);

/* ---- 9. Home, Learn, Build, Spec, Docs, Codecs Directory, Evidence, llms.txt ---- */
const home = await homePage({ extensions, demo });
write("index.html", home.html);
cpSync(join(REPO_ROOT, "web/styles/home.css"), join(OUT, "home.css"));

{
  for (const r of home.rows) {
    const rawExample = JSON.parse(readFileSync(join(cycleLogExamplesDir, `${r.name}.model.json`), "utf8"));
    const encodeText = rawExample.bundle || rawExample.shlink ? JSON.stringify(rawExample) : stringifyCardContents(rawExample);
    const e = await cachedMerkleEncode("cycle-log", JSON.parse(encodeText));
    const card = bytesToDigits(pack({ codec: { id: MERKLE_CODEC_ID }, input: e.bytes }));
    if (card !== r.digits) throw new Error(`examples/${r.name}.model.json does not encode to ${r.name} card`);
    write(`codecs/cycle-log/examples/${r.name}.card.json`, JSON.stringify({ bundle: JSON.parse(r.bundleText) }, null, 2) + "\n");
    write(`codecs/cycle-log/examples/${r.name}.card.txt`, `shc2:/${r.digits}\n`);
  }
}

const learn = await learnPages({ published, cycleLog: cycleLogPublished, rows: home.rows, extensions, demo });
write("learn/index.html", learn.index);
write("learn/anatomy/index.html", learn.anatomy);
write("learn/trust/index.html", learn.trust);
write("learn/codecs/index.html", learn.codecs);

const build = await buildPages({ codecCount: published.length + 1 + extensions.length });
write("build/index.html", build.index);
write("build/read/index.html", build.read);
write("build/make/index.html", build.make);
write("build/make/example/index.html", build.makeExample);
write("build/issue/index.html", build.issue);
write("build/codec/index.html", build.codec);

const docs = docList();
const rendered = renderDocs(docs);
for (const r of rendered) write(`${r.doc.out}index.html`, renderDocPageHtml(r));

{
  const normativeSpecs = docs.filter((d) => d.group === "spec");
  const domainNames = [cycleLogPublished.name, ...extensions.map((e) => e.name)];
  const codecRows = [
    {
      name: "raw",
      addressing: `Registered (${rawPublished.id})`,
    },
    {
      name: "fhir",
      addressing: `Registered (${MERKLE_CODEC_ID})`,
      hubHref: "fhir-codec/",
      formatHref: "fhir-codec/",
      formatLabel: "SPEC.md",
      mappingHref: "fhir-codec/extending/",
      mappingLabel: "EXTENDING.md",
      modelHref: "../packs/catalog.json",
      modelLabel: "catalog.json",
    },
    ...domainNames.map((name) => ({
      name,
      addressing: "Pack (SHA-256)",
    })),
  ];
  write("spec/index.html", renderSpecIndexHtml({ normativeSpecs, codecRows }));
}

const codeSystem = JSON.parse(codeSystemText);
write(
  "packs/index.html",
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
  "codecs/index.html",
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=../packs/"><link rel="icon" href="data:,"><link rel="canonical" href="../packs/"><title>Redirecting to Packs</title></head><body><p>Moved to <a href="../packs/">Packs</a>.</p></body></html>\n`,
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

{
  const builtPages: string[] = [];
  const walkHtml = (dir: string) => {
    for (const entry of readdirSync(join(OUT, dir)).sort()) {
      const p = dir ? `${dir}/${entry}` : entry;
      const full = join(OUT, p);
      if (statSync(full).isDirectory()) walkHtml(p);
      else if (entry === "index.html") builtPages.push(p.replace(/index\.html$/, ""));
    }
  };
  walkHtml("");
  builtPages.push("evidence/");
  builtPages.sort();

  const fontFileList = readdirSync(join(REPO_ROOT, "web/styles/fonts")).filter((f: string) => f.endsWith(".woff2"));
  const fontBytes = fontFileList.reduce((a: number, f: string) => a + statSync(join(REPO_ROOT, "web/styles/fonts", f)).size, 0);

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
      mlDsaVerifier: { bytes: mlDsaVerifierWasm.length, sha256: mlDsaVerifierSha256, wasm: mlDsaVerifierWasm },
      mlDsaDemoSigner: { bytes: mlDsaDemoSignerWasm.length, sha256: mlDsaDemoSignerSha256, wasm: mlDsaDemoSignerWasm },
      codeSystemConceptCount: codeSystem.concept.length,
      profileCount: cycleLogFsh.profileCount,
      valueSetCount: cycleLogFsh.valueSetCount,
      profileSuiteCount: fshProfileCodecs.length,
      fontFiles: fontFileList.length,
      fontBytes,
      merkleBenchmarks,
      packCatalog,
    }),
  );
}

/* ---- 10. Chrome verification ---- */
for (const f of ["index.html", "learn/index.html", "build/index.html", "spec/index.html", "evidence/index.html", "codecs/index.html", "profiles/index.html", "scan-test/index.html"]) {
  const html = readFileSync(join(OUT, f), "utf8");
  if (html.includes("<!--site-")) throw new Error(`${f}: unfilled header/footer marker`);
}

console.log(
  `web/build.ts -> web/dist: 4 React+Zustand Bun HTML apps (compose, view, packs inspector, import), ${packObjectFiles.length} MKV1 blobs (at /packs/ & /.well-known/shc2-packs/), ${publishedMerkleWasms} Merkle WASMs, home, learn/, build/, spec/, profiles/ (${fshProfileCodecs.length}), evidence/, codecs/ (${published.length + 1 + extensions.length}), ${rendered.length} markdown docs, demo issuer (${demo.cards.length} cards)`,
);
