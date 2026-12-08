import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hex, sha256 } from "../../../src/host.ts";
import { CYCLE_LOG_META, measureExtensions, REPO_ROOT } from "../../../tools/codec-catalog.ts";
import { buildDemoIssuer } from "../../site/demo-issuer.ts";
import type { HashAddressedCodecEntry, PublishedCodecEntry } from "./CodecsPage.tsx";
import { checkSpecRetiredTerms, retiredTerms } from "../../site/shared/terms.ts";
import { homePage, measure, resultsSection } from "./HomePage.tsx";
import { learnPages } from "./LearnPages.tsx";
import { buildPages, EXAMPLE_MODEL } from "./BuildPages.tsx";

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

    const cycleLogWasm = new Uint8Array(readFileSync(join(REPO_ROOT, CYCLE_LOG_META.module)));
    const cycleLogSha256 = hex(await sha256(cycleLogWasm));
    const cycleLog: HashAddressedCodecEntry = {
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
    expect(out.trust).toContain("Signature does not match. This card may have been altered or forged.");
    expect(out.codecs).toContain("fhir-generic");
    expect(out.codecs).toContain("cycle-log");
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
  }, 180_000);
});
