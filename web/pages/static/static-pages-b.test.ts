import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  codecTabs,
  codecsDirectoryPage,
  cycleLogHubPage,
  extensionCodecHubPage,
  rawHubPage,
  renderCodecReadme,
  renderExtensionReadme,
  type HashAddressedCodecEntry,
  type PublishedCodecEntry,
} from "./CodecsPage.tsx";
import {
  discoverFshProfileCodecs,
  fshProfilesPage,
  profilesHubPage,
} from "./ProfilesPage.tsx";
import { evidencePage } from "./EvidencePage.tsx";
import { checkSpecRetiredTerms, retiredTerms } from "../../site/shared/terms.ts";
import { CLINICAL_CODEC_GROUPS } from "../../site/shared/codec-groups.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { CycleLogToolNav } from "../../components/import/CycleLogToolNav.tsx";
import {
  CYCLE_LOG_META,
  EXTENSION_SPECS,
  FHIR_GENERIC_EXAMPLES,
  REPO_ROOT,
  type FhirGenericSampleRow,
  type MeasuredExtensionCodec,
} from "../../../tools/codec-catalog.ts";
import type { PersonaRow } from "./HomePage.tsx";
import type { DemoIssuerBundle } from "../../site/demo-issuer.ts";
import {
  AUTH_ALG,
  pack,
  packAuthHashCheck,
  packAuthInline,
  packInnerBody,
} from "../../../src/card.ts";
import { bytesToDigits, toLinkText } from "../../../src/transport.ts";

function assertCleanHtml(html: string, label: string) {
  expect(html, `${label}: unfilled site marker`).not.toContain("<!--site-");
  expect(retiredTerms(html), `${label}: retiredTerms`).toEqual([]);
  expect(checkSpecRetiredTerms(html), `${label}: checkSpecRetiredTerms`).toEqual([]);
}

function makeFixturePublished(): {
  published: PublishedCodecEntry[];
  cycleLog: HashAddressedCodecEntry;
  cycleLogRows: PersonaRow[];
  fhirGenericSamples: FhirGenericSampleRow[];
  extensions: MeasuredExtensionCodec[];
  sampleCardRaw: Uint8Array;
} {
  const fakeSha = (c: string) => c.repeat(64);

  const published: PublishedCodecEntry[] = [
    {
      id: 1,
      name: "raw",
      builtin: true,
      sha256: "",
      bytes: 0,
      summary: "Built-in zero-dependency raw-bytes identity codec.",
      module: "",
      moduleBySha256: "",
      documents: "codecs/raw/",
      canonical: false,
    },
    {
      id: 2,
      name: "fhir-generic",
      sha256: fakeSha("b"),
      bytes: 767_512,
      summary:
        "Universal multi-FHIR-version (R4–R6) Pure-Spec shc2-fhir-engine v3 baseline codec.",
      module: "codecs/2.wasm",
      moduleBySha256: `codecs/sha256/${fakeSha("b")}.wasm`,
      documents: "codecs/fhir-generic/",
      canonical: false,
    },
  ];

  const cycleLog: HashAddressedCodecEntry = {
    name: "cycle-log",
    title: CYCLE_LOG_META.title,
    sha256: fakeSha("c"),
    bytes: 8_841,
    summary: CYCLE_LOG_META.summary,
    moduleBySha256: `packs/${fakeSha("c")}.bin`,
    documents: CYCLE_LOG_META.documents,
  };

  const sampleCardRaw = pack({ codec: { id: 1 }, input: new TextEncoder().encode('{"bundle":{}}') });

  const cycleLogRows: PersonaRow[] = [
    {
      name: "copper-iud",
      title: "1-year cycle, BBT & mucus log",
      outOfVocabulary: false,
      modelBytes: 4200,
      cardBytes: 640,
      digits: bytesToDigits(sampleCardRaw),
      qrL: 18,
      qrM: 22,
      bundleBytes: 180_000,
      entries: 365,
      deflateBytes: 14_000,
      deflateDefaultBytes: 15_200,
      deflateQr: null,
      types: new Map([["Observation", 364]]),
      firstBytes: sampleCardRaw,
      bundleText: '{"resourceType":"Bundle"}',
    },
  ];

  const fhirGenericSamples: FhirGenericSampleRow[] = [
    {
      name: "childhood-immunizations-2020",
      title: "Childhood immunization schedule",
      subtitle: "42 doses",
      fhirVersion: "4.0.1",
      hasBundle: true,
      hasShlink: false,
      entries: 43,
      origJsonBytes: 24_500,
      deflateOrigBytes: 2_900,
      deflateQrL: null,
      cardBytes: 1_120,
      payloadBytes: 1_117,
      qrL: 25,
      qrM: 29,
      digits: bytesToDigits(sampleCardRaw),
      linkHash: toLinkText(sampleCardRaw, "#"),
      origText: '{"resourceType":"Bundle"}',
      decodedText: '{"resourceType":"Bundle"}',
    },
  ];

  const extensions: MeasuredExtensionCodec[] = EXTENSION_SPECS.map((spec) => {
    return {
      name: spec.name,
      title: spec.title,
      summary: spec.summary,
      featuredSample: spec.featuredSample,
      sha256: fakeSha("d"),
      sha256Bytes: new Uint8Array(32),
      wasmRaw: new Uint8Array(0),
      wasmBytes: 6_000,
      brotliBytes: 6_000,
      imports: 0,
      exports: ["memory"],
      moduleBySha256: `packs/${fakeSha("d")}.bin`,
      readmePath: `codecs/${spec.name}/README.md`,
      samples: [
        {
          name: spec.featuredSample,
          title: `${spec.title} sample`,
          file: `codecs/${spec.name}/examples/${spec.featuredSample}.json`,
          modelBytes: 1_200,
          cardBytes: 420,
          bundleBytes: 24_000,
          entries: 12,
          deflateBytes: 3_100,
          deflateQr: null,
          qrL: 15,
          qrM: 18,
          cardRaw: sampleCardRaw,
          digits: bytesToDigits(sampleCardRaw),
          modelText: "{}",
          bundleText: '{"resourceType":"Bundle"}',
        },
      ],
    };
  });

  return { published, cycleLog, cycleLogRows, fhirGenericSamples, extensions, sampleCardRaw };
}

describe("Pack and evidence pages", () => {
  test("discoverFshProfileCodecs, fshProfilesPage, and profilesHubPage render cleanly", () => {
    const discovered = discoverFshProfileCodecs();
    expect(discovered.length).toBeGreaterThanOrEqual(1);
    const names = discovered.map((c) => c.codec);
    expect(names).toEqual([...names].sort());

    const ips = discovered.find((c) => c.codec === "ips-full");
    expect(ips).toBeDefined();
    expect(ips!.closedBundleId).toBe("shc2-ips-bundle");

    const built = fshProfilesPage(ips!);
    expect(built.html).toContain("<!doctype html>");
    expect(built.html).toContain('id="contract"');
    expect(built.html).toContain('id="profiles"');
    expect(built.html).toContain('class="code-copy"');
    expect(built.html).toContain("navigator.clipboard");
    expect(built.body).toContain("shc2-ips-bundle");
    expect(built.files.some((f) => f.path === "codecs/ips-full/profiles/profiles.json")).toBe(true);
    expect(built.files.some((f) => f.path === "StructureDefinition/shc2-ips-bundle.json")).toBe(true);
    expect(built.files.some((f) => f.path === "StructureDefinition/shc2-ips-bundle")).toBe(true);
    expect(built.summary).toBe(ips!);
    assertCleanHtml(built.body, "fshProfilesPage.body");
    assertCleanHtml(built.html, "fshProfilesPage.html");

    const hubHtml = profilesHubPage({ fshCodecs: discovered });
    expect(hubHtml).toContain("<!doctype html>");
    expect(hubHtml).toContain('id="suites"');
    expect(hubHtml).toContain('id="methodology"');
    expect(hubHtml).toContain("../codecs/ips-full/profiles/");
    expect(hubHtml).toContain("../codecs/cycle-log/profiles/");
    expect(hubHtml).toContain("../StructureDefinition/shc2-ips-bundle.json");
    expect(hubHtml).toContain("../cards/bp-smbp.json");
    expect(hubHtml).toContain("../StructureDefinition/card-bp-smbp-open.json");
    expect(hubHtml).toContain("../StructureDefinition/card-bp-smbp-strict.json");
    assertCleanHtml(hubHtml, "profilesHubPage");
  });

  test("codecsDirectoryPage and codecTabs render cleanly with zero retired terms", () => {
    const { cycleLog, fhirGenericSamples, extensions } =
      makeFixturePublished();

    const tabsHtml = codecTabs({ name: "cycle-log", active: "overview", base: "" });
    expect(tabsHtml).toContain('class="codec-tabs"');
    expect(tabsHtml).toContain('aria-current="page"');
    expect(tabsHtml).toContain('href="profiles/"');
    expect(tabsHtml).toContain('href="notes/"');

    const dirHtml = codecsDirectoryPage({
      fhirGenericSamples,
      cycleLog,
      extensions,
    });
    expect(dirHtml).toContain("<!doctype html>");
    expect(dirHtml).toContain('id="hash-addressed"');
    expect(dirHtml).toContain('id="anatomy"');
    expect(dirHtml).toContain('id="base"');
    expect(dirHtml).toContain('id="authoring"');
    expect(dirHtml).toContain('id="ext-cycle-log"');
    expect(dirHtml).toContain('id="ext-ips-full"');
    // Verify 3 clinical category subsections and canonical clinical sort order (ips-full before cycle-log before eye-exam)
    for (const g of CLINICAL_CODEC_GROUPS) {
      expect(dirHtml).toContain(`id="group-${g.id}"`);
    }
    expect(dirHtml).not.toContain("including cycle-log");
    expect(dirHtml).not.toContain("13 clinical specialties");
    expect(dirHtml.indexOf('id="ext-ips-full"')).toBeLessThan(dirHtml.indexOf('id="ext-cycle-log"'));
    expect(dirHtml.indexOf('id="ext-cycle-log"')).toBeLessThan(
      dirHtml.indexOf('id="ext-eye-exam"'),
    );
    assertCleanHtml(dirHtml, "codecsDirectoryPage");
  });

  test("rawHubPage, cycleLogHubPage, and extensionCodecHubPage render cleanly", async () => {
    const { published, cycleLog, cycleLogRows, extensions, sampleCardRaw } = makeFixturePublished();
    const rawCodec = published[0]!;

    const rawReadme = renderCodecReadme(
      readFileSync(join(REPO_ROOT, "codecs/raw/README.md"), "utf8"),
      { name: "raw" },
    );
    const rawHtml = await rawHubPage({
      codec: rawCodec,
      readmeHtml: rawReadme,
      sampleCardRaw,
      sampleJsonBytes: 128,
    });
    expect(rawHtml).toContain('id="samples"');
    expect(rawHtml).toContain('id="overview"');
    assertCleanHtml(rawHtml, "rawHubPage");

    const stressRow: PersonaRow = {
      ...cycleLogRows[0]!,
      name: "own-vocabulary",
      title: "app with its own scales and codes throughout",
      outOfVocabulary: true,
    };
    const codeSystem = JSON.parse(
      readFileSync(join(REPO_ROOT, "codecs/cycle-log/CodeSystem-cycle-log.json"), "utf8"),
    );
    const clHtml = await cycleLogHubPage({
      codec: cycleLog,
      readmeHtml: renderCodecReadme(readFileSync(join(REPO_ROOT, "codecs/cycle-log/README.md"), "utf8"), {
        name: "cycle-log",
      }),
      rows: [...cycleLogRows, stressRow],
      codeSystem,
    });
    expect(clHtml).toContain('id="tools"');
    expect(clHtml).toContain('id="sample-files"');
    expect(clHtml).toContain('id="results"');
    expect(clHtml).toContain('id="codesystem"');
    expect(clHtml).toContain('id="about"');
    expect(clHtml).toContain("Import a calendar");
    expect(clHtml).toContain("Unsigned");
    expect(clHtml).toContain('href="../../view/#shc2:/');
    expect(clHtml).not.toContain('href="../../#shc2:/');
    assertCleanHtml(clHtml, "cycleLogHubPage");

    const ipsExt = extensions.find((e) => e.name === "ips-full")!;
    const ipsReadme = renderExtensionReadme(
      readFileSync(join(REPO_ROOT, ipsExt.readmePath), "utf8"),
      ipsExt,
    );
    const extHtml = await extensionCodecHubPage({
      ext: ipsExt,
      readmeHtml: ipsReadme,
    });
    expect(extHtml).toContain('id="samples"');
    expect(extHtml).toContain('id="contents"');
    expect(extHtml).toContain('id="about"');
    expect(extHtml).not.toContain("model.d.ts");
    expect(extHtml).not.toContain("Non-canonical");
    expect(extHtml).not.toContain('href="mapping/"');
    for (const html of [clHtml, extHtml]) {
      expect(html).not.toMatch(/Shared runtime|per-domain WASM|shc2-merkle-(en|de)code\.wasm|Quick launch/);
      expect(html).toContain("Open and strict profiles");
      expect(html).toContain("Preparation options");
      expect(html).toContain("Compare unsigned sizes");
      expect(html.indexOf("<h2>Compression Pack")).toBeGreaterThan(html.indexOf('id="about"'));
    }
    assertCleanHtml(extHtml, "extensionCodecHubPage");
  });

  test("evidencePage renders cleanly with all required anchors and SVG charts", async () => {
    const fixture = makeFixturePublished();
    // The page reads every per-sample number from these build-time measurements and requires
    // its flagship samples, so give every catalog sample a fixture row.
    const cycleLogRows: PersonaRow[] = [
      ...fixture.cycleLogRows,
      { ...fixture.cycleLogRows[0]!, name: "power-tracker", title: "Heavy fertility & cycle log" },
    ];
    const fhirGenericSamples: FhirGenericSampleRow[] = FHIR_GENERIC_EXAMPLES.map((e) => ({
      ...fixture.fhirGenericSamples[0]!,
      name: e.name,
      title: e.title,
    }));
    const extensions: MeasuredExtensionCodec[] = fixture.extensions.map((ext) => ({
      ...ext,
      samples: EXTENSION_SPECS.find((s) => s.name === ext.name)!.samples.map((s) => ({
        ...ext.samples[0]!,
        name: s.name,
        title: s.title,
        file: s.file,
      })),
    }));

    const innerBody = packInnerBody({
      codec: { id: 1 },
      input: new Uint8Array(400),
    });
    const hashCardRaw = packAuthHashCheck({
      inner: innerBody,
      iss: "lab.smarthealth.cards",
      salt: new Uint8Array(16),
    });
    const es384CardRaw = packAuthInline({
      inner: innerBody,
      algId: AUTH_ALG.ES384,
      keyRef: { kind: "iss-kid", iss: "lab.smarthealth.cards", kidPrefix: new Uint8Array(8) },
      sig: new Uint8Array(96),
    });
    const mldsaCardRaw = packAuthInline({
      inner: innerBody,
      algId: AUTH_ALG.ML_DSA_65,
      keyRef: { kind: "iss-kid", iss: "lab.smarthealth.cards", kidPrefix: new Uint8Array(8) },
      sig: new Uint8Array(3309),
    });

    const demo: DemoIssuerBundle = {
      issuer: "lab.smarthealth.cards",
      kid: "demo-kid-01",
      es384Kid: "demo-es384-01",
      jwksJson: '{"keys":[]}',
      files: [{ path: "demo-shl/ips-polypharmacy-full.jwe", content: "x".repeat(16_000) }],
      cards: [
        {
          id: "ips-full/epatient-dave",
          kind: "hash-listed",
          modeBadge: "Hash-listed",
          codecName: "ips-full",
          title: "ePatient Dave",
          subtitle: "Hash-listed",
          cardBytes: hashCardRaw.length,
          qrL: 16,
          viewerHash: toLinkText(hashCardRaw, "#"),
          cardBody: bytesToDigits(hashCardRaw),
          isLinkForm: false,
        },
        {
          id: "ips-full/us-polypharmacy-ips",
          kind: "signed",
          modeBadge: "ES384 inline",
          codecName: "ips-full",
          title: "US polypharmacy IPS",
          subtitle: "ES384 inline",
          cardBytes: es384CardRaw.length,
          qrL: 18,
          viewerHash: toLinkText(es384CardRaw, "#"),
          cardBody: bytesToDigits(es384CardRaw),
          isLinkForm: false,
        },
        {
          id: "ips-full/oncology-traveler-mldsa",
          kind: "signed",
          modeBadge: "ML-DSA-65 inline",
          codecName: "ips-full",
          title: "Oncology traveler",
          subtitle: "ML-DSA-65 inline",
          cardBytes: mldsaCardRaw.length,
          qrL: null,
          viewerHash: toLinkText(mldsaCardRaw, "#"),
          cardBody: toLinkText(mldsaCardRaw, ""),
          isLinkForm: true,
        },
        {
          id: "ips-full/hybrid-ips-with-shlink",
          kind: "linked",
          modeBadge: "Offline QR + SHL",
          codecName: "ips-full",
          title: "Hybrid IPS",
          subtitle: "Offline QR + SHL",
          cardBytes: 565,
          qrL: 17,
          viewerHash: toLinkText(hashCardRaw, "#"),
          cardBody: bytesToDigits(hashCardRaw),
          isLinkForm: false,
          shlPath: "demo-shl/ips-polypharmacy-full.jwe",
        },
      ],
      shlTargets: [
        {
          id: "ips-polypharmacy-full",
          title: "Full Longitudinal EHR IPS",
          subtitle: "100 resources",
          url: "https://lab.smarthealth.cards/demo-shl/ips-polypharmacy-full.jwe",
          key: "test-key",
          flag: "L",
          exp: 2_000_000_000,
          label: "Full IPS",
          remoteInnerB64: "",
          targetEntries: 100,
          targetFhirBytes: 12345,
          remoteCodecName: "ips-full",
        },
      ],
      signedSamples: {},
    };

    const html = await evidencePage({
      cycleLogRows,
      fhirGenericSamples,
      extensions,
      demo,
      fontFiles: 12,
      fontBytes: 240_000,
    });

    expect(html).toContain("<!doctype html>");
    for (const id of [
      "compression",
      "auth-budget",
      "scan-density",
      "sandbox",
      "samples",
      "measurements",
      "fonts",
    ]) {
      expect(html, `missing id="${id}"`).toContain(`id="${id}"`);
    }
    expect(html).toContain("<svg ");
    expect(html).toContain("data-sample-group");
    expect(html).toContain("data-card-bytes");
    expect(html).toContain('id="all-samples"');
    expect(html).not.toContain('id="sitemap"');
    assertCleanHtml(html, "evidencePage");
  });

  test("CycleLogToolNav (the import page's tabs) matches the cycle-log Pack page's tabs, Tools current", () => {
    const navHtml = renderToStaticMarkup(createElement(CycleLogToolNav));
    const hubTabs = codecTabs({ name: "cycle-log", active: "tools", base: "../" });
    const labels = (html: string) => [...html.matchAll(/<a [^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
    expect(labels(navHtml).slice(0, labels(hubTabs).length)).toEqual(labels(hubTabs));
    expect(navHtml).toContain('href="../"');
    expect(navHtml).not.toContain("format/");
    expect(navHtml).toContain('href="../../../compose/?codec=cycle-log"');
    assertCleanHtml(navHtml, "CycleLogToolNav");
  });
});
