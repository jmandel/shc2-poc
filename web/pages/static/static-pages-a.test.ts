import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../../../src/host.ts";
import { CYCLE_LOG_META, loadCodecManifest, measureExtensions, REPO_ROOT } from "../../../tools/codec-catalog.ts";
import { buildDemoIssuer } from "../../site/demo-issuer.ts";
import { docList, renderDocs } from "../../site/docs.ts";
import { buildLlms } from "../../site/llms.ts";
import { DOC_LINKS, MENU_SPEC_LINKS } from "../../site/nav.ts";
import { DOMAIN_CODECS_ORDERED } from "../../site/shared/codec-groups.ts";
import type { HashAddressedCodecEntry, PublishedCodecEntry } from "./CodecsPage.tsx";
import { checkSpecRetiredTerms, retiredTerms } from "../../site/shared/terms.ts";
import { renderDocPageHtml } from "./DocPage.tsx";
import { homePage, measure, resultsSection } from "./HomePage.tsx";
import { learnPages } from "./LearnPages.tsx";
import { buildPages, EXAMPLE_MODEL } from "./BuildPages.tsx";
import { discoverFshProfileCodecs, profilesHubPage } from "./ProfilesPage.tsx";
import { renderSpecIndexHtml } from "./SpecIndexPage.tsx";

function assertCleanStaticPage(html: string, label: string, expectedIds: string[]) {
  expect(html.length, `${label}: non-empty HTML`).toBeGreaterThan(1000);
  expect(html.startsWith("<!doctype html>"), `${label}: starts with doctype`).toBe(true);
  expect(html.includes("<!--site-"), `${label}: no unfilled site markers`).toBe(false);
  expect(retiredTerms(html), `${label}: zero retiredTerms`).toEqual([]);
  expect(checkSpecRetiredTerms(html), `${label}: zero checkSpecRetiredTerms`).toEqual([]);
  for (const id of expectedIds) {
    expect(html, `${label}: contains id="${id}"`).toContain(`id="${id}"`);
  }
}

describe("Stage M4-A React 19 SSR static pages (HomePage, LearnPages, BuildPages)", () => {
  test("HomePage renders home, measure, and resultsSection cleanly", async () => {
    const extensions = await measureExtensions();
    const demo = await buildDemoIssuer(extensions);

    const measured = await measure();
    expect(measured.rows.length).toBeGreaterThan(0);
    expect(measured.cycleLogSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(measured.fhirGenericId).toBe(2);

    const { html, rows, summary } = await homePage({ extensions, demo });
    expect(rows.length).toBe(measured.rows.length);
    expect(summary).toHaveProperty("hero");
    expect(summary).toHaveProperty("rows");

    assertCleanStaticPage(html, "HomePage (/)", [
      "main",
      "four-ideas",
      "how-it-works",
      "idea-codecs",
      "idea-trust",
      "idea-hybrid",
      "doors",
      "status",
    ]);

    // Root #shc2:/ redirect script in <head> before stylesheets
    const headHtml = html.slice(0, html.indexOf("</head>"));
    expect(headHtml).toContain('location.replace("view/"+h)');
    expect(headHtml).toContain('href="common.css"');
    expect(headHtml).toContain('href="home.css"');

    // Declarative <QrSvg /> and pipeline SVG
    expect(html).toContain('class="pipeline-svg"');
    expect(html).toContain('shape-rendering="crispEdges"');
    expect(html).toContain('class="qr-link"');

    // Canonical clinical codec ordering in #idea-codecs (fhir-generic first, then DOMAIN_CODECS_ORDERED)
    const ideaSection = html.slice(html.indexOf('id="idea-codecs"'), html.indexOf('id="idea-trust"'));
    const tileOrder = ["fhir-generic", ...DOMAIN_CODECS_ORDERED];
    let lastPos = -1;
    for (const codecName of tileOrder) {
      const pos = ideaSection.indexOf(`<code>${codecName}</code>`);
      expect(pos, `#idea-codecs includes ${codecName} in canonical order`).toBeGreaterThan(lastPos);
      lastPos = pos;
    }

    // Minified-JSON denominator for childhood-immunizations-2020 (21x under universal A0 Merkle) & offline resilience copy
    expect(ideaSection).toContain("<b>21×</b> smaller");
    expect(html).not.toContain("trade offline speed for full clinical depth");
    expect(html).toContain("offline resilience");

    // ResultsSection compatibility helper
    const resultsHtml = resultsSection(rows, "../../");
    expect(resultsHtml).toContain('id="results"');
    expect(resultsHtml).toContain('id="plot-cap"');
    expect(resultsHtml).toContain('id="results-cap"');
    expect(retiredTerms(resultsHtml)).toEqual([]);
    expect(checkSpecRetiredTerms(resultsHtml)).toEqual([]);
  }, 180_000);

  test("LearnPages renders /learn/, /learn/anatomy/, /learn/trust/, and /learn/codecs/", async () => {
    const extensions = await measureExtensions();
    const demo = await buildDemoIssuer(extensions);
    const { rows } = await measure();

    const registry = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8"));
    const published: PublishedCodecEntry[] = [];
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

    const clManifest = registry.merkle?.manifests?.find((m: { domain: string }) => m.domain === "cycle-log");
    const cycleLogSha256 = clManifest?.sha256 ?? "";
    const cycleLog: HashAddressedCodecEntry = {
      name: CYCLE_LOG_META.name,
      title: CYCLE_LOG_META.title,
      paradigm: CYCLE_LOG_META.paradigm,
      sha256: cycleLogSha256,
      bytes: clManifest?.overlayBytes ?? 0,
      summary: CYCLE_LOG_META.summary,
      moduleBySha256: `packs/${cycleLogSha256}.bin`,
      documents: CYCLE_LOG_META.documents,
      canonical: CYCLE_LOG_META.canonical,
    };

    const out = await learnPages({ published, cycleLog, rows, extensions, demo });

    assertCleanStaticPage(out.index, "LearnPages (/learn/)", ["walkthroughs", "explanations", "next"]);
    assertCleanStaticPage(out.anatomy, "LearnPages (/learn/anatomy/)", [
      "walkthrough",
      "glossary",
      "end-to-end",
      "stages",
      "inside-codec",
      "sizes",
    ]);
    assertCleanStaticPage(out.trust, "LearnPages (/learn/trust/)", [
      "auth-patterns",
      "live-demos",
      "trust-states",
      "check-order",
    ]);
    assertCleanStaticPage(out.codecs, "LearnPages (/learn/codecs/)", [
      "two-classes",
      "why-closed-profiles",
      "all-codecs",
    ]);

    expect(out.anatomy).toContain('shape-rendering="crispEdges"');
    expect(out.anatomy).toContain(".arch-glossary");
    expect(out.anatomy).toContain("svg-scroll");
    expect(out.anatomy).toContain("fhir-generic");
    expect(out.trust).toContain("Signature does not match. This card may have been altered or forged.");
    expect(out.trust).toContain("<span>Inline signed QR (<code>ES384</code>)</span>");
    expect(out.codecs).toContain("<code>fhir</code>");
    expect(out.codecs).toContain("cycle-log");
    expect(out.codecs).not.toContain("plus 13 clinical specialties");
    // ips-full must be classified as Specialty domain, never Universal baseline, and #all-codecs must follow DOMAIN_CODECS_ORDERED
    const allCodecsSection = out.codecs.slice(out.codecs.indexOf('id="all-codecs"'));
    const ipsRowIdx = allCodecsSection.indexOf("<code>ips-full</code>");
    expect(ipsRowIdx).toBeGreaterThan(-1);
    const ipsRowSlice = allCodecsSection.slice(ipsRowIdx, ipsRowIdx + 350);
    expect(ipsRowSlice).toContain("Specialty domain");
    expect(ipsRowSlice).not.toContain("Universal baseline");

    let lastCodecIdx = -1;
    for (const c of ["raw", "fhir", ...DOMAIN_CODECS_ORDERED]) {
      const idx = allCodecsSection.indexOf(`<code>${c}</code>`);
      expect(idx, `/learn/codecs/ #all-codecs includes ${c} in canonical order`).toBeGreaterThan(lastCodecIdx);
      lastCodecIdx = idx;
    }
  }, 180_000);

  test("BuildPages exports EXAMPLE_MODEL and renders all 6 /build/ pages cleanly", async () => {
    expect(EXAMPLE_MODEL).toBeDefined();
    expect(typeof EXAMPLE_MODEL).toBe("object");

    const out = await buildPages({ codecCount: 16 });
    expect(out.facts.cardBytes).toBeGreaterThan(0);
    expect(out.facts.entries).toBeGreaterThan(0);
    expect(out.facts.bundleBytes).toBeGreaterThan(0);
    expect(out.facts.qrVersion).toBeGreaterThan(0);
    expect(out.facts.refusals).toHaveLength(3);

    assertCleanStaticPage(out.index, "BuildPages (/build/)", ["roles", "agents"]);
    assertCleanStaticPage(out.read, "BuildPages (/build/read/)", ["check-order", "minimal-code", "linked"]);
    assertCleanStaticPage(out.make, "BuildPages (/build/make/)", ["model", "budget", "encode", "refusals", "next"]);
    assertCleanStaticPage(out.makeExample, "BuildPages (/build/make/example/)", [
      "status",
      "example-card",
      "example-card-h",
      "card-ver-badge",
      "qr-link",
      "qr",
      "qr-caption",
      "kpi-qr",
      "kpi-bytes",
      "kpi-fhir",
      "open-viewer-btn",
      "copy-link-btn",
      "copy-digits-btn",
      "copy-status",
      "card-link-anchor",
      "digits",
      "fhir-details-summary",
      "fhir-preview",
    ]);
    assertCleanStaticPage(out.issue, "BuildPages (/build/issue/)", [
      "jwks",
      "patterns",
      "hash-lists",
      "linked-records",
    ]);
    assertCleanStaticPage(out.codec, "BuildPages (/build/codec/)", ["authoring-guides", "closed-profiles"]);

    // Highlighted code blocks + auto-injected copy script
    expect(out.read).toContain('class="code-copy"');
    expect(out.read).toContain("navigator.clipboard.writeText");
    expect(out.make).toContain('class="code-copy"');
    expect(out.make).toContain("navigator.clipboard.writeText");

    // Live interactive browser module script on /build/make/example/
    expect(out.makeExample).toContain('<script type="module">');
    expect(out.makeExample).toContain('document.body.dataset.ready = "1"');
    expect(out.makeExample).toContain("window.example =");
    expect(out.makeExample).toContain("<noscript>");
    expect(out.makeExample).not.toContain("&lt;svg ");
    expect(out.make).not.toContain("all 14 hash-addressed domain codecs, including");
  }, 180_000);

  test("Nav, SpecIndexPage, DocPage, ProfilesPage, llms.ts, and docs satisfy UX & retired-term invariants", async () => {
    // 1. Footer DOC_LINKS includes all 11 normative specs + profiles/; Menu shows the streamlined core specs
    const expectedSpecHrefs = [
      "spec/fhir-codec/",
      "spec/fhir-codec/extending/",
      "spec/overview/",
      "spec/transport/",
      "spec/card/",
      "spec/auth/",
      "spec/codec-abi/",
      "spec/registry/",
      "spec/codec-kit/",
      "spec/linked-records/",
      "spec/reader/",
      "profiles/",
    ];
    for (const h of expectedSpecHrefs) {
      expect(DOC_LINKS.some((l) => l.href === h), `DOC_LINKS includes ${h}`).toBe(true);
    }
    for (const h of ["spec/", "spec/fhir-codec/", "spec/fhir-codec/extending/", "spec/card/", "spec/auth/", "spec/linked-records/"]) {
      expect(MENU_SPEC_LINKS.some((l) => l.href === h), `MENU_SPEC_LINKS includes ${h}`).toBe(true);
    }

    // 2. DocPage & renderDocs strip duplicate Standing: paragraph from body
    const docs = docList();
    const sampleDocs = docs.filter(
      (d) =>
        d.src === "spec/fhir-codec/SPEC.md" ||
        d.src === "spec/fhir-codec/EXTENDING.md" ||
        d.src === "spec/overview.md" ||
        d.src === "docs/decisions.md" ||
        d.src === "docs/making-a-codec.md" ||
        d.src === "docs/model-dts-guide.md" ||
        d.src === "codecs/cycle-log/MAPPING.md",
    );
    const rendered = renderDocs(sampleDocs);
    for (const r of rendered) {
      const pageHtml = renderDocPageHtml(r);
      expect(pageHtml, `${r.doc.src}: keeps .spec-standing pill`).toContain('class="spec-standing"');
      expect(pageHtml, `${r.doc.src}: strips duplicate Standing: body line`).not.toMatch(/<p>\s*Standing:/i);
      expect(checkSpecRetiredTerms(pageHtml), `${r.doc.src}: zero checkSpecRetiredTerms`).toEqual([]);
    }

    // 3. SpecIndexPage lists baselines first, then 14 domain codecs in alphabetical order
    const normativeSpecs = docs.filter((d) => d.group === "spec");
    expect(normativeSpecs).toHaveLength(11);
    const rawNames = ["raw", "fhir-generic", "cycle-log", "ecg-strip", "ips-full", "adi-polst", "pgx-cpic"];
    const specHtml = renderSpecIndexHtml({
      normativeSpecs,
      codecRows: rawNames.map((name) => {
        const m = loadCodecManifest(name);
        return {
          name,
          addressing: m?.addressing === "registered" ? `Registered (${m.id})` : "Hash-addressed",
        };
      }),
    });
    assertCleanStaticPage(specHtml, "SpecIndexPage (/spec/)", ["protocol-specs", "codec-specs", "verification"]);
    const codecSpecsSection = specHtml.slice(specHtml.indexOf('id="codec-specs"'));
    const expectedAlphaOrder = ["raw", "fhir-generic", "adi-polst", "cycle-log", "ecg-strip", "ips-full", "pgx-cpic"];
    let prevIdx = -1;
    for (const c of expectedAlphaOrder) {
      const idx = codecSpecsSection.indexOf(`<code>${c}</code>`);
      expect(idx, `/spec/ orders ${c} alphabetically after baselines`).toBeGreaterThan(prevIdx);
      prevIdx = idx;
    }

    // 4. ProfilesPage renders crisp 14-row table without duplicate 14-card grid
    const fshCodecs = discoverFshProfileCodecs();
    const profilesHtml = profilesHubPage({ fshCodecs });
    assertCleanStaticPage(profilesHtml, "ProfilesPage (/profiles/)", ["suites", "methodology"]);
    expect(profilesHtml).not.toContain('class="card-tile"');

    // 5. Scrubbed copy relics & zero retired terms in registry.json, docs, and llms.ts
    for (const relFile of ["registry.json", "docs/making-a-codec.md", "docs/model-dts-guide.md"]) {
      const text = readFileSync(join(REPO_ROOT, relFile), "utf8");
      expect(text.toLowerCase(), `${relFile}: no 'including cycle-log' relic`).not.toContain("including cycle-log");
      expect(text.toLowerCase(), `${relFile}: no 'including \`cycle-log\`' relic`).not.toContain("including `cycle-log`");
      expect(checkSpecRetiredTerms(text), `${relFile}: zero checkSpecRetiredTerms`).toEqual([]);
    }

    const extensions = await measureExtensions();
    const registry = JSON.parse(readFileSync(join(REPO_ROOT, "registry.json"), "utf8"));
    const fgEntry = registry.codecs.find((c: { name: string }) => c.name === "fhir" || c.name === "shc2-merkle" || c.name === "fhir-generic");
    const fgWasm = new Uint8Array(readFileSync(join(REPO_ROOT, fgEntry.module)));
    const { llms } = buildLlms({
      published: [
        {
          id: 1,
          name: "raw",
          sha256: "",
          bytes: 0,
          summary: registry.codecs[0].summary,
          module: "",
          moduleBySha256: "",
        },
        {
          id: fgEntry.id,
          name: fgEntry.name,
          sha256: hex(await sha256(fgWasm)),
          bytes: fgWasm.length,
          summary: fgEntry.summary,
          module: `codecs/${fgEntry.id}.wasm`,
          moduleBySha256: `codecs/sha256/${hex(await sha256(fgWasm))}.wasm`,
        },
      ],
      extensions,
      fshProfileCodecs: fshCodecs,
    });
    expect(llms).not.toContain("plus 13 clinical");
    expect(llms.toLowerCase()).not.toContain("including `cycle-log`, zero exceptions");
    expect(checkSpecRetiredTerms(llms)).toEqual([]);
  }, 180_000);
});
