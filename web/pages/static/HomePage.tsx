import { examples, sourceUrl } from "../explore/data.ts";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { normalize } from "../../../codecs/cycle-log/model-lib.ts";
import { stringify, stringifyCardContents, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { MERKLE_CODEC_ID, pack } from "../../../src/card.ts";
import { hexToBytes } from "../../../src/host.ts";
import { getLocalMerkleRuntime } from "../../../src/merkle-local.ts";
import { bytesToDigits, qrVersionForBytes, toLinkText, toViewerQr } from "../../../src/transport.ts";
import { versionFor } from "../../site/shared/qrfit.ts";
import { OUT_OF_VOCABULARY } from "../../../tools/gen-site-data.ts";
import { sampleTitle } from "../../site/shared/terms.ts";
import type { DemoIssuerBundle } from "../../site/demo-issuer.ts";
import { cachedMerkleRoundTrip, FHIR_GENERIC_EXAMPLES, type MeasuredExtensionCodec } from "../../../tools/codec-catalog.ts";
import { buildRootRedirectScript, collectRootRedirectAliases } from "../../core/viewer/alias-keys.ts";
import { QrSvg } from "../../components/QrSvg.tsx";
import { renderStaticPageHtml } from "../../components/SiteLayout.tsx";

const utf8 = new TextEncoder();

export interface PersonaRow {
  name: string;
  title: string;
  outOfVocabulary: boolean;
  modelBytes: number;
  cardBytes: number;
  digits: string;
  qrL: number | null;
  qrM: number | null;
  bundleBytes: number;
  entries: number;
  deflateBytes: number;
  /** the same at zlib's default level (6), what the browser's CompressionStream gives */
  deflateDefaultBytes: number;
  deflateQr: number | null;
  types: Map<string, number>;
  firstBytes: Uint8Array;
  bundleText: string;
}

export async function measure(): Promise<{
  rows: PersonaRow[];
  cycleLogSha256: string;
  cycleLogSha256Bytes: Uint8Array;
  fhirGenericId: number;
  fhirGenericBytes: number;
  moduleBytes: number;
  exports: string[];
  imports: number;
}> {
  const merkleRt = await getLocalMerkleRuntime();
  const cycleLogSha256 = merkleRt.manifestHashForDomain("cycle-log")!;
  const cycleLogSha256Bytes = hexToBytes(cycleLogSha256);
  const fhirGenericId = MERKLE_CODEC_ID;
  const fhirGenericBytes = merkleRt.decodeWasmBytes.length;
  const rows: PersonaRow[] = await Promise.all(
    SAMPLES.map(async (s) => {
      const model = JSON.stringify(normalize(s.model));
      const rt = await cachedMerkleRoundTrip("cycle-log", stringifyCardContents(s.model));
      const bundleText = stringify(rt.bundle);
      if (bundleText !== stringify(toBundle(s.model))) {
        throw new Error(`${s.name}: the decoded card differs from the Bundle built by to-bundle.ts`);
      }
      const card = pack({ codec: { id: MERKLE_CODEC_ID }, input: rt.encBytes });
      const bundle = utf8.encode(bundleText);
      const deflateBytes = Bun.deflateSync(bundle, { level: 9 }).length;
      const deflateDefaultBytes = Bun.deflateSync(bundle).length;
      const entries = rt.bundle.entry as { resource: { resourceType: string } }[];
      const types = new Map<string, number>();
      for (const e of entries) types.set(e.resource.resourceType, (types.get(e.resource.resourceType) ?? 0) + 1);
      return {
        name: s.name,
        title: sampleTitle(s.title),
        outOfVocabulary: OUT_OF_VOCABULARY.includes(s.name),
        modelBytes: utf8.encode(model).length,
        cardBytes: card.length,
        digits: bytesToDigits(card),
        qrL: qrVersionForBytes(card.length, { ecLevel: "L" }),
        qrM: qrVersionForBytes(card.length, { ecLevel: "M" }),
        bundleBytes: bundle.length,
        entries: entries.length,
        deflateBytes,
        deflateDefaultBytes,
        deflateQr: versionFor(deflateBytes, "viewer"),
        types,
        firstBytes: card,
        bundleText,
      };
    }),
  );
  return {
    rows,
    cycleLogSha256,
    cycleLogSha256Bytes,
    fhirGenericId,
    fhirGenericBytes,
    moduleBytes: merkleRt.decodeWasmBytes.length,
    exports: WebAssembly.Module.exports(merkleRt.decoder.module).map((e) => e.name),
    imports: WebAssembly.Module.imports(merkleRt.decoder.module).length,
  };
}

export async function homePage(opts: {
  extensions: MeasuredExtensionCodec[];
  demo: DemoIssuerBundle;
}): Promise<{ html: string; rows: PersonaRow[] }> {
  const { extensions, demo } = opts;
  const { rows } = await measure();
  const rootRedirectScript = buildRootRedirectScript(
    collectRootRedirectAliases({
      cycleLogSamples: rows.map((r) => r.name),
      genericSamples: FHIR_GENERIC_EXAMPLES.map((e) => e.name),
      extensions,
      demoIds: demo.cards.map((c) => c.id),
    }),
  );
  const bp = extensions.find(e => e.name === "bp-smbp")!.samples.find(s => s.name === "minimal-7d")!;
  const html = renderStaticPageHtml({
    title: "SMART Health Cards Lab · How much fits in a QR?",
    description: "Explore a working health card, change its contents and measure what fits. Follow the same FHIR record from issuance to an offline scan.",
    current: "home", root: "", css: "home.css", mainClass: "home",
    headExtra: <><script dangerouslySetInnerHTML={{ __html: rootRedirectScript }} />
      <script type="module" src="explore/main.js" /></>,
    children: <>
      <div className="intro">
        <p className="eyebrow">SHC2 · Experimental format</p>
        <h1>How much health data fits in a QR?</h1>
        <p>Start with a week of blood pressure readings. Change the example or add local codes to see how the whole FHIR record travels in a single scan.</p>
      </div>
      <div id="explorer">
        <div className="fallback">
          <a href={toLinkText(bp.cardRaw,"view/#")} aria-label="Open blood pressure example"><QrSvg qr={toViewerQr(bp.cardRaw)}/></a>
          <p>Seven days of blood pressure readings · {bp.cardBytes} bytes unsigned. Enable JavaScript to change the example.</p>
        </div>
      </div>
      <section id="how-it-works">
        <h2>What travels with the patient?</h2>
        <div id="four-ideas" className="field-guide">
          <div id="idea-codecs"><h3>One record</h3><p>The issuer selects a FHIR Bundle. The encoder preserves numbers, order, local codes and extensions. <a href="compose/">Prepare and sign a card</a>.</p></div>
          <div><h3>Shared knowledge</h3><p>Before scanning, a reader installs common FHIR data and a Pack for each use case. Each specialty card names its Pack by digest. <a href="packs/inspector/">Inspect a Pack</a>.</p></div>
          <div id="idea-trust"><h3>Offline reading</h3><p>The reader reconstructs the record. A signature can be checked locally with an existing issuer key. <a href="view/">Try the reader</a>.</p></div>
          <div id="idea-hybrid"><h3>Longer records</h3><p>Some documents need more space. An issuer can select a smaller summary and link to the full record. <a href="learn/capacity/">See what fits</a>.</p></div>
        </div>
      </section>
      <section id="doors"><h2>Inspect the original FHIR</h2>
        <ul className="source-list">{examples.map(([type, title, first]) =>
          <li key={type}><a href={sourceUrl(type, first)}>{title}</a></li>)}</ul>
        <p><a href="build/">Implementation guides</a> · <a href="spec/">Specifications</a> · <a href="evidence/">Measurements</a> · <a href="scan-test/">Test scanning</a></p>
      </section>
      <section id="status"><h2>Research prototype</h2><p>This format is under review. Use example data only. The demo signing key is public. QR capacity estimates do not guarantee that a particular camera can read a printed card.</p></section>
    </>,
  });
  return { html, rows };
}
