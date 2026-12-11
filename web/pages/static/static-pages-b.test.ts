import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  codecTabs,
  codecsDirectoryPage,
  cycleLogHubPage,
  extensionCodecHubPage,
  fhirGenericHubPage,
  loadCodecManifest,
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
import { CycleLogToolNav } from "../../components/explain/CycleLogToolNav.tsx";
import { docList } from "../../site/docs.ts";
import {
  CYCLE_LOG_META,
  EXTENSION_SPECS,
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
import { hex, sha256 } from "../../../src/host.ts";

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
  const rawManifest = loadCodecManifest("raw")!;
  const fgManifest = loadCodecManifest("fhir-generic")!;
  const clManifest = loadCodecManifest("cycle-log")!;

  const published: PublishedCodecEntry[] = [
    {
      id: rawManifest.id ?? 1,
      name: "raw",
      builtin: true,
      sha256: "",
      bytes: 0,
      summary: "Built-in zero-dependency raw-bytes identity codec.",
      module: "",
      moduleBySha256: "",
      documents: "codecs/raw/",
      canonical: rawManifest.canonical,
    },
    {
      id: fgManifest.id ?? 2,
      name: "fhir-generic",
      sha256: fgManifest.sha256,
      bytes: fgManifest.wasmBytes,
      summary:
        "Universal multi-FHIR-version (R4–R6) Pure-Spec shc2-fhir-engine v3 baseline codec.",
      module: "codecs/2.wasm",
      moduleBySha256: `codecs/sha256/${fgManifest.sha256}.wasm`,
      documents: "codecs/fhir-generic/",
      canonical: fgManifest.canonical,
    },
  ];

  const cycleLog: HashAddressedCodecEntry = {
    name: "cycle-log",
    title: CYCLE_LOG_META.title,
    paradigm: CYCLE_LOG_META.paradigm,
    sha256: clManifest.sha256,
    bytes: clManifest.wasmBytes,
    summary: CYCLE_LOG_META.summary,
    moduleBySha256: `codecs/sha256/${clManifest.sha256}.wasm`,
    documents: CYCLE_LOG_META.documents,
    canonical: CYCLE_LOG_META.canonical,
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
      preparedJsonBytes: 21_000,
      deflateOrigBytes: 2_900,
      deflateQrL: null,
      zstdDefaultCardBytes: 1_120,
      zstdDefaultPayloadBytes: 1_117,
      zstdPreserveCardBytes: 1_450,
      zstdPreservePayloadBytes: 1_447,
      savedBytes: 330,
      rewrittenRefs: 42,
      strippedIds: 43,
      qrL: 25,
      qrM: 29,
      digits: bytesToDigits(sampleCardRaw),
      linkHash: toLinkText(sampleCardRaw, "#"),
      origText: '{"resourceType":"Bundle"}',
      decodedText: '{"resourceType":"Bundle"}',
    },
  ];

  const extensions: MeasuredExtensionCodec[] = EXTENSION_SPECS.map((spec) => {
    const m = loadCodecManifest(spec.name)!;
    return {
      name: spec.name,
      title: spec.title,
      paradigm: spec.paradigm,
      summary: spec.summary,
      featuredSample: spec.featuredSample,
      sha256: m.sha256,
      sha256Bytes: new Uint8Array(32),
      wasmRaw: new Uint8Array(0),
      wasmBytes: m.wasmBytes,
      brotliBytes: m.brotliBytes,
      imports: 0,
      exports: m.exports,
      moduleBySha256: `codecs/sha256/${m.sha256}.wasm`,
      readmePath: `codecs/${spec.name}/README.md`,
      modelDtsPath: `codecs/${spec.name}/model.d.ts`,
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

describe("Stage M4-B static React 19 SSR pages", () => {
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
    assertCleanHtml(hubHtml, "profilesHubPage");
  });

  test("codecsDirectoryPage and codecTabs render cleanly with zero retired terms", () => {
    const { published, cycleLog, cycleLogRows, fhirGenericSamples, extensions } =
      makeFixturePublished();

    const tabsHtml = codecTabs({ name: "cycle-log", active: "overview", base: "" });
    expect(tabsHtml).toContain('class="codec-tabs"');
    expect(tabsHtml).toContain('aria-current="page"');
    expect(tabsHtml).toContain('href="profiles/"');
    expect(tabsHtml).toContain('href="notes/"');

    const dirHtml = codecsDirectoryPage({
      note: "Pinned registry note.",
      published,
      fhirGenericSamples,
      cycleLog,
      cycleLogRows,
      extensions,
    });
    expect(dirHtml).toContain("<!doctype html>");
    expect(dirHtml).toContain('id="directory"');
    expect(dirHtml).toContain('id="hash-addressed"');
    expect(dirHtml).toContain('id="compare"');
    expect(dirHtml).toContain('id="authoring"');
    expect(dirHtml).toContain('id="codec-1"');
    expect(dirHtml).toContain('id="codec-2"');
    expect(dirHtml).toContain('id="ext-cycle-log"');
    expect(dirHtml).toContain('id="ext-ips-full"');
    // Verify 3 clinical category subsections and canonical clinical sort order (ips-full before cycle-log before oncology-mcode)
    for (const g of CLINICAL_CODEC_GROUPS) {
      expect(dirHtml).toContain(`id="group-${g.id}"`);
    }
    expect(dirHtml).not.toContain("including cycle-log");
    expect(dirHtml).not.toContain("13 clinical specialties");
    expect(dirHtml.indexOf('id="codec-1"')).toBeLessThan(dirHtml.indexOf('id="codec-2"'));
    expect(dirHtml.indexOf('id="ext-ips-full"')).toBeLessThan(dirHtml.indexOf('id="ext-cycle-log"'));
    expect(dirHtml.indexOf('id="ext-cycle-log"')).toBeLessThan(
      dirHtml.indexOf('id="ext-oncology-mcode"'),
    );
    assertCleanHtml(dirHtml, "codecsDirectoryPage");
  });

  test("rawHubPage, fhirGenericHubPage, cycleLogHubPage, and extensionCodecHubPage render cleanly", async () => {
    const { published, cycleLog, cycleLogRows, fhirGenericSamples, extensions, sampleCardRaw } =
      makeFixturePublished();
    const rawCodec = published[0]!;
    const fgCodec = published[1]!;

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

    const fgReadme = renderCodecReadme(
      readFileSync(join(REPO_ROOT, "codecs/fhir-generic/README.md"), "utf8"),
      { name: "fhir-generic", wasmHref: "../2.wasm" },
    );
    const fgHtml = await fhirGenericHubPage({
      codec: fgCodec,
      samples: fhirGenericSamples,
      readmeHtml: fgReadme,
    });
    expect(fgHtml).toContain('id="benchmarks"');
    expect(fgHtml).toContain('id="overview"');
    expect(fgHtml).toContain("SpecDict-2M + Brotli-11 / LZMA1");
    expect(fgHtml).toContain("Peak compression");
    expect(fgHtml).toContain("Best QR version");
    expect(fgHtml).not.toContain("fhir112k.dict");
    expect(fgHtml).not.toContain("112 KiB FHIR dict");
    assertCleanHtml(fgHtml, "fhirGenericHubPage");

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
      docs: docList(),
      rows: [...cycleLogRows, stressRow],
      profileCount: 15,
      valueSetCount: 4,
      codeSystem,
    });
    expect(clHtml).toContain('id="tools"');
    expect(clHtml).toContain('id="sample-files"');
    expect(clHtml).toContain('id="results"');
    expect(clHtml).toContain('id="codesystem"');
    expect(clHtml).toContain('href="../../home.css"');
    expect(clHtml).toContain("Peak compression");
    expect(clHtml).toContain("Best QR version");
    expect(clHtml).toContain("Quick launch clinical");
    expect(clHtml).toContain("stress-test fixtures");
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
    assertCleanHtml(extHtml, "extensionCodecHubPage");
  });

  test("evidencePage renders cleanly with all required anchors and SVG charts", async () => {
    const { published, cycleLog, cycleLogRows, fhirGenericSamples, extensions } =
      makeFixturePublished();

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
          remoteCodecName: "ips-full",
        },
      ],
      signedSamples: {},
    };

    const verifierWasm = new Uint8Array(
      readFileSync(join(REPO_ROOT, "verify/ml-dsa-65.wasm")),
    );
    const signerWasm = new Uint8Array(
      readFileSync(join(REPO_ROOT, "verify/ml-dsa-65-demo-signer.wasm")),
    );

    const html = await evidencePage({
      published,
      cycleLog,
      cycleLogRows,
      fhirGenericSamples,
      extensions,
      demo,
      docs: docList(),
      builtPages: ["", "codecs/", "evidence/", "profiles/"],
      mlDsaVerifier: {
        bytes: verifierWasm.length,
        sha256: hex(await sha256(verifierWasm)),
        wasm: verifierWasm,
      },
      mlDsaDemoSigner: {
        bytes: signerWasm.length,
        sha256: hex(await sha256(signerWasm)),
        wasm: signerWasm,
      },
      codeSystemConceptCount: 42,
      profileCount: 15,
      valueSetCount: 4,
      profileSuiteCount: 14,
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
      "research",
      "sitemap",
      "fonts",
    ]) {
      expect(html, `missing id="${id}"`).toContain(`id="${id}"`);
    }
    expect(html).toContain("<svg ");
    expect(html).toContain('id="ev-sig-hatch"');
    expect(html).toContain('id="ev-es384-hatch"');
    expect(html).toContain('class="ev-chart-scroll"');
    expect(html).toContain('paint-order="stroke"');
    expect(html).toContain('id="all-samples"');
    expect(html).toContain("Domain case study · cycle-log");
    assertCleanHtml(html, "evidencePage");
  });

  test("CycleLogToolNav renders CodecTabs parity and cross-tool links with zero retired terms", () => {
    for (const active of ["lab", "explain", "import"] as const) {
      const navHtml = renderToStaticMarkup(createElement(CycleLogToolNav, { active }));
      expect(navHtml).toContain('class="codec-tabs"');
      expect(navHtml).toContain('aria-label="cycle-log sections"');
      expect(navHtml).toContain('aria-label="cycle-log interactive tools"');
      expect(navHtml).toContain('href="../"');
      expect(navHtml).toContain('href="../format/"');
      expect(navHtml).toContain('href="../../../compose/?codec=cycle-log"');
      assertCleanHtml(navHtml, `CycleLogToolNav(${active})`);
    }
  });
});
