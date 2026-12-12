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
import {
  cachedMerkleRoundTrip,
  FHIR_GENERIC_EXAMPLES,
  type MeasuredExtensionCodec,
} from "../../../tools/codec-catalog.ts";
import { buildRootRedirectScript, collectRootRedirectAliases } from "../../core/viewer/alias-keys.ts";
import { qrToSvg } from "../../../src/qr.ts";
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
      for (const e of entries)
        types.set(e.resource.resourceType, (types.get(e.resource.resourceType) ?? 0) + 1);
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
}): Promise<{ html: string; rows: PersonaRow[]; images: Map<string, string> }> {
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
  const images = new Map<string, string>();
  const slides: Array<{
    id: string;
    title: string;
    sample: string;
    fact: string;
    reason: string;
    bytes: Uint8Array;
    image: string;
    version: number;
  }> = examples.map(([id, title, first]) => {
    const [name, fact, reason] = stories[id];
    const sample = name || first;
    const bytes =
      id === "cycle-log"
        ? rows.find((r) => r.name === sample)!.firstBytes
        : extensions.find((e) => e.name === id)!.samples.find((s) => s.name === sample)!.cardRaw;
    const qr = toViewerQr(bytes);
    const image = "examples/" + id + ".svg";
    images.set(image, qrToSvg(qr));
    return { id, title, sample, fact, reason, bytes, image, version: qr.version };
  });
  for (const [id, title, sample, fact, reason] of [
    [
      "link",
      "Health Link",
      "shlink-only-compact",
      "Just the link.",
      "The QR carries access details. Opening the encrypted patient summary needs a connection.",
    ],
    [
      "hybrid",
      "Summary + Health Link",
      "hybrid-ips-with-shlink",
      "Two ways to read.",
      "Open the summary offline, then follow the link for more detail when connected.",
    ],
  ]) {
    const bytes = extensions
      .find((e) => e.name === "ips-full")!
      .samples.find((s) => s.name === sample)!.cardRaw;
    const qr = toViewerQr(bytes);
    const image = "examples/" + id + ".svg";
    images.set(image, qrToSvg(qr));
    slides.push({ id, title, sample, fact, reason, bytes, image, version: qr.version });
  }
  const html = renderStaticPageHtml({
    title: "SMART Health Cards Lab · Health data in a QR code",
    description: "Scan example health cards and see what a reader can recover offline.",
    current: "home",
    root: "",
    css: "home.css",
    mainClass: "home",
    headExtra: (
      <>
        <script dangerouslySetInnerHTML={{ __html: rootRedirectScript }} />
        <script type="module" src="gallery/main.js" />
      </>
    ),
    children: (
      <>
        <div className="showcase">
          <div className="intro">
            <p className="eyebrow">SHC2 · Experimental format</p>
            <h1>Health data in a QR code</h1>
            <p>A card can carry a FHIR record, a SMART Health Link, or both.</p>
            <div id="how-it-works">
              <div className="flow" aria-label="From issuer to reader">
                <div>
                  <svg aria-hidden="true" viewBox="0 0 48 48">
                    <path d="M10 4h19l9 9v31H10zM28 5v10h9M17 22h14M17 28h14M17 34h9" />
                  </svg>
                  Record or link
                </div>
                <span aria-hidden="true">→</span>
                <div>
                  <svg aria-hidden="true" viewBox="0 0 48 48">
                    <path d="M5 5h14v14H5zM29 5h14v14H29zM5 29h14v14H5zM29 29h7v7h7v7M28 42h3M42 28v2M11 12h2M35 12h2M11 36h2" />
                  </svg>
                  Compact QR
                </div>
                <span aria-hidden="true">→</span>
                <div>
                  <svg aria-hidden="true" viewBox="0 0 48 48">
                    <rect x="10" y="3" width="28" height="42" rx="5" />
                    <path d="M17 24l5 5 10-12M22 39h4" />
                  </svg>
                  Reader
                </div>
              </div>
              <ul id="four-ideas">
                <li id="idea-codecs">
                  <b>Share once.</b> Readers preload common codes and patterns in Packs.
                </li>
                <li>
                  <b>Read offline.</b> Recover what’s on the card. Following a link may require a connection.
                </li>
                <li id="idea-trust">
                  <b>Check the source.</b> A trusted issuer key lets a reader verify an inline signature.
                </li>
              </ul>
            </div>
            <a href="learn/">How it works →</a>
          </div>
          <div
            className="gallery"
            role="region"
            aria-roledescription="carousel"
            aria-label="Example health cards"
          >
            <div className="gallery-nav">
              <button type="button" aria-label="Previous example" data-move="-1">
                ←
              </button>
              <span id="position">1 of {slides.length}</span>
              <button type="button" aria-label="Next example" data-move="1">
                →
              </button>
            </div>
            <div aria-live="polite" aria-atomic="true">
              {slides.map(({ id, title, sample, fact, reason, bytes, image, version }, i) => (
                <article key={id} hidden={i !== 0} data-card={id} aria-label={title}>
                  <h2>{title}</h2>
                  <a className="scan-example" href={toLinkText(bytes, "view/#")}>
                    <img width="272" height="272" src={image} alt={title + " example QR"} />
                    Scan or open in reader ↗
                  </a>
                  <p className="gallery-size">
                    {bytes.length} bytes · V{version}-L · unsigned
                  </p>
                  <p>
                    <strong>{fact}</strong> {reason}
                  </p>
                  <div className="gallery-links">
                    {id === "link" || id === "hybrid" ? (
                      <a href={sourceUrl("ips-full", sample)}>Inspect card JSON</a>
                    ) : (
                      <>
                        <a href={"explore/?type=" + id + "&sample=" + sample}>Change the example</a> ·{" "}
                        <a href={sourceUrl(id, sample)}>View FHIR</a>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
            <div className="gallery-dots">
              {slides.map(({ id, title }, i) => (
                <button
                  key={id}
                  type="button"
                  aria-label={"Show " + title}
                  aria-pressed={i === 0}
                  title={title}
                />
              ))}
            </div>
          </div>
        </div>
        <div id="doors" className="next-links">
          <a href="explore/">Explore capacity</a>
          <a href="compose/">Compose a card</a>
          <a href="author/">Define a card</a>
          <a href="build/journey/">Follow a scan</a>
          <a href="evidence/">See measurements</a>
        </div>
        <p id="idea-hybrid">
          Too much for one QR? <a href="learn/capacity/">Compare shorter summaries and linked records</a>.
        </p>
        <p id="status">Research prototype. Use example data only. Demo signing keys are public.</p>
      </>
    ),
  });
  return { html, rows, images };
}

const stories: Record<(typeof examples)[number][0], [string, string, string]> = {
  "bp-smbp": [
    "",
    "14 readings in one week.",
    "Bring morning and evening values, timing and device details to the next visit.",
  ],
  "ips-full": [
    "",
    "28 connected entries.",
    "A transfer summary keeps allergies, conditions and medicines together, even across systems.",
  ],
  "insurance-card": [
    "family-ppo-full",
    "Family coverage.",
    "Scan once to see how a patient, subscriber, insurer and plan relate.",
  ],
  "dental-chart": [
    "",
    "A tooth-by-tooth chart.",
    "Repeated findings compress together while each observation keeps its location.",
  ],
  "cycle-log": [
    "",
    "A portable calendar.",
    "Move a history of recorded dates between apps without sharing an account.",
  ],
  "ecg-strip": [
    "wearable-6lead-limb",
    "15,000 signal values.",
    "Carry a six-lead recording that a reader can plot again from the original samples.",
  ],
  "cgm-agp": [
    "",
    "864 glucose observations.",
    "Three days of readings retain the shape of the curve between daily averages.",
  ],
  "growth-chart": [
    "full-childhood-0-to-18y",
    "Birth to age 18.",
    "Bring years of measurements to a new practice and redraw the growth chart.",
  ],
  "eye-exam": [
    "glasses-and-contacts-rx",
    "Glasses and contact lenses.",
    "Carry the details for each eye in a form another application can read.",
  ],
};

export function explorePage() {
  return renderStaticPageHtml({
    title: "Explore QR capacity · SMART Health Cards Lab",
    description: "Measure changes to a FHIR record with a live encoder.",
    current: "learn",
    root: "../",
    css: "../home.css",
    mainClass: "home",
    headExtra: <script type="module" src="main.js" />,
    children: (
      <>
        <div className="intro">
          <p className="eyebrow">Compression lab</p>
          <h1>How much fits in a QR?</h1>
          <p>
            Choose a record, change its contents and compare the actual size with and without shared
            compression data.
          </p>
        </div>
        <div id="explorer">
          <p>Enable JavaScript to run the encoder.</p>
        </div>
        <p>
          <a href="../learn/capacity/">Read the capacity study</a> ·{" "}
          <a href="../compose/">Prepare and sign a card</a>
        </p>
      </>
    ),
  });
}
