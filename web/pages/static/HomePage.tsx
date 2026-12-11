// The home page, rendered at build time with React 19 SSR. Every number on it is computed here:
// each sample record is encoded by the real codec module (shc_encode), its card is decoded back
// (shc_decode) and checked against the Bundle built independently by to-bundle.ts, the Bundle
// is compressed with DEFLATE for comparison, and QR versions come from the site's QR encoder.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { normalize } from "../../../codecs/cycle-log/model-lib.ts";
import { stringify, stringifyCardContents, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { CHECK_BYTES, ES384_SIG_BYTES, MERKLE_CODEC_ID, pack } from "../../../src/card.ts";
import { hexToBytes } from "../../../src/host.ts";
import { getLocalMerkleRuntime } from "../../../src/merkle-local.ts";
import { bytesToDigits, qrVersionForBytes, SCHEME, toLinkText, toViewerQr } from "../../../src/transport.ts";
import { ML_DSA_65_SIG_BYTES } from "../../../verify/verifier.ts";
import { capacity, versionFor } from "../../site/shared/qrfit.ts";
import { OUT_OF_VOCABULARY } from "../../../tools/gen-site-data.ts";
import { DOMAIN_CODECS_ORDERED } from "../../site/shared/codec-groups.ts";
import { PAGE_NAMES, qrVersionText, sampleTitle, TERMS } from "../../site/shared/terms.ts";
import type { DemoIssuerBundle } from "../../site/demo-issuer.ts";
import {
  cachedMerkleRoundTrip,
  EXTENSION_SPECS,
  FHIR_GENERIC_EXAMPLES,
  getMeasuredSamples,
  loadMeasurements,
  measureFhirGenericSamples,
  type MeasuredExtensionCodec,
  type MeasurementsFile,
} from "../../../tools/codec-catalog.ts";
import { buildRootRedirectScript, collectRootRedirectAliases } from "../../core/viewer/alias-keys.ts";
import { QrSvg } from "../../components/QrSvg.tsx";
import { renderStaticPageHtml, REPO } from "../../components/SiteLayout.tsx";

const repo = join(import.meta.dir, "../../..");
const utf8 = new TextEncoder();
const num = new Intl.NumberFormat("en-US");
const HERO = "copper-iud";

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

/* ---------------------------------------------------------------- */

const WORDS = [
  "No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen", "Twenty",
];
const words = (n: number) => WORDS[n] ?? String(n);
const listJoin = (xs: string[]) =>
  xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
const qrText = (v: number | null) => (v ? `Version ${v}` : "none");

export function fmtSize(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${num.format(n)} B`;
}

function deflateRange(rows: PersonaRow[]): string {
  const pct = rows.map((r) => (100 * (r.deflateDefaultBytes - r.deflateBytes)) / r.deflateBytes);
  return `${Math.round(Math.min(...pct))}% to ${Math.round(Math.max(...pct))}%`;
}

const PLOT_TICKS = [
  [10, "10 B"],
  [100, "100 B"],
  [1000, "1 kB"],
  [10_000, "10 kB"],
  [100_000, "100 kB"],
  [1_000_000, "1 MB"],
] as const;

/** The dot plot: card, DEFLATE and FHIR bytes per sample record on one log axis, with what one QR code holds. */
function SizePlot({ rows, v22, v40 }: { rows: PersonaRow[]; v22: number; v40: number }) {
  const lo = 1;
  const hi = 6.3; // 10 bytes .. 2 MB
  const x = (n: number) => `${(((Math.log10(n) - lo) / (hi - lo)) * 100).toFixed(2)}%`;
  const sorted = [...rows].sort((a, b) => a.cardBytes - b.cardBytes);

  return (
    <figure className="plot" aria-labelledby="plot-cap">
      <figcaption id="plot-cap">
        Bytes for each record, on a logarithmic scale: the card, DEFLATE of the FHIR JSON, and the FHIR JSON itself. The
        shaded band is what one QR code holds with the viewer URL prefix; the lines mark Version 22 ({num.format(v22)}{" "}
        bytes) and Version 40 ({num.format(v40)} bytes). The table below has every value.
      </figcaption>
      <p className="legend" aria-hidden="true">
        <span>
          <i className="m card" />
          Card
        </span>
        <span>
          <i className="m deflate" />
          DEFLATE of the FHIR JSON
        </span>
        <span>
          <i className="m fhir" />
          FHIR JSON
        </span>
        <span>
          <i className="sw" />
          Fits one QR code
        </span>
      </p>
      <div className="plot-rows" aria-hidden="true">
        <div className="prow head">
          <span className="pl" />
          <div className="ptrack axis">
            {PLOT_TICKS.map(([v, l], i) => (
              <span key={v} className={i % 2 ? "tick odd" : "tick"} style={{ left: x(v) }}>
                {l}
              </span>
            ))}
          </div>
        </div>
        {sorted.map((r) => (
          <div key={r.name} className="prow">
            <span className="pl">{r.name}</span>
            <div className="ptrack">
              {PLOT_TICKS.map(([v]) => (
                <i key={v} className="gl" style={{ left: x(v) }} />
              ))}
              <i className="fits" style={{ width: x(v40) }} />
              <i className="line" style={{ left: x(v22) }} />
              <i className="line l40" style={{ left: x(v40) }} />
              <i
                className="m fhir"
                style={{ left: x(r.bundleBytes) }}
                title={`${r.name}: FHIR JSON, ${num.format(r.bundleBytes)} bytes`}
              />
              <i
                className="m deflate"
                style={{ left: x(r.deflateBytes) }}
                title={`${r.name}: DEFLATE of the FHIR JSON, ${num.format(r.deflateBytes)} bytes`}
              />
              <i
                className="m card"
                style={{ left: x(r.cardBytes) }}
                title={`${r.name}: card, ${num.format(r.cardBytes)} bytes`}
              />
            </div>
          </div>
        ))}
        <div className="prow foot">
          <span className="pl" />
          <div className="ptrack axis">
            <span className="qlabel to-left" style={{ left: x(v22) }}>
              Version 22
            </span>
            <span className="qlabel to-right" style={{ left: x(v40) }}>
              Version 40
            </span>
          </div>
        </div>
      </div>
    </figure>
  );
}

/** The measured results for the cycle-log sample records, rendered on /codecs/cycle-log/. */
export function ResultsSection({ rows, root }: { rows: PersonaRow[]; root: string }) {
  const v22 = capacity(22, "viewer");
  const v25 = capacity(25, "viewer");
  const v30 = capacity(30, "viewer");
  const v40 = capacity(40, "viewer");
  const hero = rows.find((r) => r.name === HERO)!;
  const overV22 = rows.filter((r) => (r.qrL ?? 41) > 22);
  const deflateFits = rows.filter((r) => r.deflateQr != null);
  const oovCount = rows.filter((r) => r.outOfVocabulary).length;
  const oovCountWord = ["no", "one", "two", "three", "four"][oovCount] ?? String(oovCount);

  return (
    <section id="results">
      <h2>
        {words(rows.length)} {TERMS.samples}, measured
      </h2>
      <div className="prose">
        <p>
          Each record below was encoded by the codec, decoded back, and checked byte for byte against a FHIR Bundle
          built independently from the same data. QR versions are for the full text (viewer URL prefix plus digits) at
          error correction level L (the level SMART Health Cards 1.x uses) and M. SMART Health Cards 1.x treats Version
          22 ({num.format(v22)} bytes in this form) as the practical limit; Version 40, the largest QR code, holds{" "}
          {num.format(v40)} bytes.
        </p>
        <p>
          {overV22.length
            ? `${overV22.length} of the ${rows.length} records need more than Version 22 at level L: ${overV22.map((r) => `${r.name} (Version ${r.qrL})`).join(", ")}.`
            : "Every record fits within Version 22 at level L."}{" "}
          The {oovCountWord} records marked “own vocabulary” keep most of their data in an app&apos;s own codes and
          scales, which a card can carry but must spell out once. DEFLATE, the usual general-purpose compression, fits{" "}
          {deflateFits.length ? listJoin(deflateFits.map((r) => `${r.name} (Version ${r.deflateQr})`)) : "none of them"}{" "}
          into a QR code{deflateFits.length ? " and none of the others" : ""}.
        </p>
      </div>
      <SizePlot rows={rows} v22={v22} v40={v40} />
      <div className="tablewrap" tabIndex={0} role="region" aria-labelledby="results-cap">
        <table className="results">
          <caption id="results-cap">
            Card, QR code, FHIR and DEFLATE sizes for each {TERMS.sample}
          </caption>
          <thead>
            <tr>
              <th>Record</th>
              <th className="n">Card, bytes</th>
              <th className="n">QR at L</th>
              <th className="n">QR at M</th>
              <th className="n">FHIR JSON, bytes</th>
              <th className="n">Entries</th>
              <th className="n">DEFLATE, bytes</th>
              <th className="n">DEFLATE QR at L</th>
              <th className="n">FHIR ÷ card</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.name} className={r.outOfVocabulary ? "oov" : undefined}>
                <th scope="row">
                  <a href={`${root}view/${toLinkText(r.firstBytes, "#")}`}>{r.name}</a>
                  {r.outOfVocabulary && (
                    <>
                      {" "}
                      <span className="tag">own vocabulary</span>
                    </>
                  )}
                  <span className="sub">{r.title}</span>
                </th>
                <td className="n">{num.format(r.cardBytes)}</td>
                <td className="n">{qrText(r.qrL)}</td>
                <td className="n">{qrText(r.qrM)}</td>
                <td className="n">{num.format(r.bundleBytes)}</td>
                <td className="n">{num.format(r.entries)}</td>
                <td className="n">{num.format(r.deflateBytes)}</td>
                <td className="n">{r.deflateQr ? `Version ${r.deflateQr}` : "fits none"}</td>
                <td className="n">{num.format(Math.round(r.bundleBytes / r.cardBytes))}×</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="note prose">
        DEFLATE here is raw DEFLATE (no zlib header) at zlib&apos;s highest level, 9, measured at build time on the
        minified FHIR JSON and written into the QR code the same way as a card. The{" "}
        <a href={`${root}codecs/cycle-log/lab/`}>{PAGE_NAMES.lab.toLowerCase()}</a> and browser benchmarks use the
        browser&apos;s <code>CompressionStream</code>, which takes no level and gives zlib&apos;s default, 6:{" "}
        {deflateRange(rows)} more bytes for these records ({hero.name}: {num.format(hero.deflateDefaultBytes)} against{" "}
        {num.format(hero.deflateBytes)}). Card bytes include the 33-byte hash-addressed codec reference (
        <code>0x00 || sha256</code>) and the {CHECK_BYTES}-byte check. Version 25 holds {num.format(v25)} bytes and
        Version 30 holds {num.format(v30)} in this form.
      </p>
    </section>
  );
}

/** String-returning compatibility wrapper for `ResultsSection`. */
export function resultsSection(rows: PersonaRow[], root: string): string {
  return renderToStaticMarkup(<ResultsSection rows={rows} root={root} />);
}

/* ---------------------------------------------------------------- */

interface ShowcaseTile {
  codec: string;
  domain: string;
  detail: string;
  addressing: "universal" | "sha256";
  addressBadge: string;
  cardBytes: number;
  fhirBytes: number;
  deflateBytes: number;
  deflateQr: number | null;
  qrL: number | null;
  ratio: number;
  viewHref: string;
}

function readMeasurementsSnapshot(): MeasurementsFile | null {
  const p = join(repo, "measurements/codecs.json");
  if (!existsSync(p)) return null;
  return loadMeasurements();
}

async function measureGenericChildhoodVaccines(
  fhirGenericId: number,
  measurements: MeasurementsFile | null,
): Promise<ShowcaseTile> {
  const measured = await measureFhirGenericSamples(fhirGenericId);
  const s = measured.samples.find((e) => e.name === "childhood-immunizations-2020")!;
  const measSample = measurements?.codecs["fhir-generic"]?.samples.find(
    (e) => e.name === "childhood-immunizations-2020",
  );
  const entries = s.entries || 43;
  const fhirBytes = measSample?.fhirBytes ?? utf8.encode(s.decodedText).length;
  const deflateBytes = measSample?.rawDeflateBytes ?? s.deflateOrigBytes;
  const deflateQr = measSample ? measSample.deflateQrL : s.deflateQrL;
  return {
    codec: "fhir-generic",
    domain: "Childhood Vaccines (Born 2020)",
    detail: `${entries - 1} doses incl. COVID-19 · any R4–R6 Bundle`,
    addressing: "universal",
    addressBadge: `id ${fhirGenericId} · baseline`,
    cardBytes: s.zstdDefaultCardBytes,
    fhirBytes,
    deflateBytes,
    deflateQr,
    qrL: s.qrL,
    ratio: Math.round(fhirBytes / s.zstdDefaultCardBytes),
    viewHref: `view/${s.linkHash}`,
  };
}

const DOMAIN_META: Record<string, { domain: string; sample: string; detail: (entries: number) => string }> = {
  "ips-full": {
    domain: "Emergency IPS Summary",
    sample: "us-polypharmacy-ips",
    detail: (e) => `${e} resources · 732k clinical terms`,
  },
  "bp-smbp": {
    domain: "Home Blood Pressure Log",
    sample: "stage2-90d",
    detail: (e) => `${e} resources · 180 readings over 90 days`,
  },
  "cied-implant": {
    domain: "Cardiac Device (CIED) Card",
    sample: "icd-abandoned-lead-mri-unsafe",
    detail: (e) => `${e} resources · UDI, leads & MRI safety`,
  },
  "adi-polst": {
    domain: "Advance Directive & POLST",
    sample: "dnr-comfort-polst",
    detail: (e) => `${e} resources · DNR orders & 2 proxies`,
  },
  "insurance-card": {
    domain: "Digital Insurance Card",
    sample: "family-ppo-full",
    detail: (e) => `${e} resources · RxBIN/PCN & 15 benefits`,
  },
  "eye-exam": {
    domain: "Eye Care Exam & Vision Rx",
    sample: "poag-glaucoma-3yr",
    detail: (e) => `${e} resources · 3-yr IOP, RNFL & glasses Rx`,
  },
  "oncology-mcode": {
    domain: "Oncology & Biomarker Card",
    sample: "nsclc-egfr-targeted",
    detail: (e) => `${e} resources · staging, 5 biomarkers & therapy`,
  },
  "growth-chart": {
    domain: "Pediatric Growth Chart",
    sample: "full-childhood-0-to-18y",
    detail: (e) => `${e} resources · 30 visits (birth–18 yr)`,
  },
  "genetic-pedigree": {
    domain: "Genetic Family Pedigree",
    sample: "lynch-syndrome-4gen",
    detail: (e) => `${e} resources · 4 generations, 22 relatives`,
  },
  "ecg-strip": {
    domain: "10-Second ECG Rhythm Strip",
    sample: "afib",
    detail: () => "Lossless waveform · irregular R-R (MIT-BIH)",
  },
  "cgm-agp": {
    domain: "14-Day CGM Glucose Trace",
    sample: "libre-14d",
    detail: () => "4,019 readings + AGP metrics · lossless",
  },
  "dental-chart": {
    domain: "32-Tooth Dental & Perio Chart",
    sample: "stage3-periodontitis",
    detail: (e) => `${e} resources · 32 teeth × 6 probing sites`,
  },
  "pgx-cpic": {
    domain: "14-Gene PGx Panel (CPIC)",
    sample: "high-risk-multi",
    detail: (e) => `${e} resources · 16 actionable drug alerts`,
  },
};

async function buildShowcaseTiles(opts: {
  fhirGenericId: number;
  hero: PersonaRow;
  extensions: MeasuredExtensionCodec[];
  measurements: MeasurementsFile | null;
}): Promise<ShowcaseTile[]> {
  const { fhirGenericId, hero, extensions, measurements } = opts;
  const extByName = new Map(extensions.map((e) => [e.name, e]));

  const fromExt = (codecName: string): ShowcaseTile | null => {
    const meta = DOMAIN_META[codecName];
    if (!meta) return null;
    const ext = extByName.get(codecName);
    if (ext) {
      const s = ext.samples.find((x) => x.name === meta.sample) ?? ext.samples[0];
      if (!s) return null;
      return {
        codec: codecName,
        domain: meta.domain,
        detail: meta.detail(s.entries),
        addressing: "sha256",
        addressBadge: "MKV1 pack",
        cardBytes: s.cardBytes,
        fhirBytes: s.bundleBytes,
        deflateBytes: s.deflateBytes,
        deflateQr: s.deflateQr,
        qrL: s.qrL,
        ratio: Math.round(s.bundleBytes / s.cardBytes),
        viewHref: `view/${toLinkText(s.cardRaw, "#")}`,
      };
    }
    const ms = measurements ? getMeasuredSamples(measurements, codecName) : [];
    const s = ms.find((x) => x.name === meta.sample) ?? ms[0];
    if (!s) return null;
    return {
      codec: codecName,
      domain: meta.domain,
      detail: meta.detail(s.entries),
      addressing: "sha256",
      addressBadge: "Pack",
      cardBytes: s.cardBytes,
      fhirBytes: s.fhirBytes,
      deflateBytes: "deflateBytes" in s ? s.deflateBytes : s.rawDeflateBytes,
      deflateQr: s.deflateQrL ?? null,
      qrL: s.qrL,
      ratio: Math.round(s.ratio),
      viewHref: `codecs/${codecName}/`,
    };
  };

  const cycleTile: ShowcaseTile = {
    codec: "cycle-log",
    domain: "1-Year Cycle & Health Log",
    detail: `${num.format(hero.entries)} resources · bleeding, BBT, mucus`,
    addressing: "sha256",
    addressBadge: "Pack",
    cardBytes: hero.cardBytes,
    fhirBytes: hero.bundleBytes,
    deflateBytes: hero.deflateBytes,
    deflateQr: hero.deflateQr,
    qrL: hero.qrL,
    ratio: Math.round(hero.bundleBytes / hero.cardBytes),
    viewHref: `view/${toLinkText(hero.firstBytes, "#")}`,
  };

  const ordered: (ShowcaseTile | null)[] = [
    await measureGenericChildhoodVaccines(fhirGenericId, measurements),
    ...DOMAIN_CODECS_ORDERED.map((name) => (name === "cycle-log" ? cycleTile : fromExt(name))),
  ];
  return ordered.filter((x): x is ShowcaseTile => x !== null);
}

export interface SharedScale {
  screenCap: number;
  denseCap: number;
  qrMaxCap: number;
  screenPct: number;
  densePct: number;
  qrMaxPct: number;
}

const SCALE_LO = 2.0; // log10(100 B)
const SCALE_HI = Math.log10(3_000_000); // ~6.477 (3 MB)

export function sharedScalePct(bytes: number): number {
  return Math.max(0, Math.min(100, ((Math.log10(Math.max(bytes, 100)) - SCALE_LO) / (SCALE_HI - SCALE_LO)) * 100));
}

export function makeSharedScale(): SharedScale {
  const screenCap = capacity(25, "viewer");
  const denseCap = capacity(33, "viewer");
  const qrMaxCap = capacity(40, "viewer");
  return {
    screenCap,
    denseCap,
    qrMaxCap,
    screenPct: sharedScalePct(screenCap),
    densePct: sharedScalePct(denseCap),
    qrMaxPct: sharedScalePct(qrMaxCap),
  };
}

export function qrZoneFor(cardBytes: number, scale: SharedScale): { label: string; cls: string } {
  if (cardBytes <= scale.screenCap) return { label: "Screen", cls: "zone-screen" };
  if (cardBytes <= scale.denseCap) return { label: "Dense Phone", cls: "zone-paper" };
  if (cardBytes <= scale.qrMaxCap) return { label: "QR Max", cls: "zone-qrmax" };
  return { label: "File / URL", cls: "zone-link" };
}

export function ScaleLegendBar({ scale }: { scale: SharedScale }) {
  return (
    <div
      className="scale-legend"
      aria-label="Shared logarithmic byte scale legend: Screen (Version 25-L), Dense Phone (~Version 33-L), and QR Max (Version 40-L)"
    >
      <div className="scale-legend-row">
        <span className="scale-legend-title">
          Log<sub>10</sub> Byte Scale (100 B → 3 MB)
        </span>
      </div>
      <div className="scale-legend-row">
        <span className="sl-item">
          <i className="sl-dot-card" />
          Compressed Card
        </span>
        <span className="sl-item">
          <i className="sl-tick-deflate" />
          Raw DEFLATE
        </span>
        <span className="sl-item">
          <i className="sl-dot-fhir" />
          FHIR JSON
        </span>
      </div>
      <div className="scale-legend-row">
        <span className="zone-chip zone-screen" title={`Phone screen comfortable scan (≤${fmtSize(scale.screenCap)})`}>
          Phone Screen ≤V25
        </span>
        <span
          className="zone-chip zone-paper"
          title={`Practical upper guideline for contemporary phone displays and cameras (≤${fmtSize(scale.denseCap)})`}
        >
          Dense Phone ≤V33
        </span>
        <span className="zone-chip zone-qrmax" title={`QR Version 40-L maximum (${fmtSize(scale.qrMaxCap)})`}>
          QR Max V40
        </span>
      </div>
    </div>
  );
}

function ShowcaseTileCard({ tile: t, scale }: { tile: ShowcaseTile; scale: SharedScale }) {
  const cardPct = sharedScalePct(t.cardBytes);
  const deflatePct = sharedScalePct(t.deflateBytes);
  const fhirPct = sharedScalePct(t.fhirBytes);
  const spanLeft = Math.min(cardPct, fhirPct);
  const spanWidth = Math.max(0.5, Math.abs(fhirPct - cardPct));
  const zone = qrZoneFor(t.cardBytes, scale);

  const chipText = t.qrL != null ? `${zone.label} · V${t.qrL}` : ".shc2 / URL";

  return (
    <article className={`qr-tile${t.addressing === "universal" ? " is-universal" : ""}`}>
      <div className="qr-tile-top">
        <h3>{t.domain}</h3>
        <span className={`addr-badge ${t.addressing === "universal" ? "addr-uni" : "addr-hash"}`}>
          {t.addressBadge}
        </span>
      </div>
      <p className="qr-tile-sub">
        <code>{t.codec}</code> · {t.detail}
      </p>
      <div className="qr-tile-metrics">
        <span className="metric-ratio">
          <b>{num.format(t.ratio)}×</b> smaller
        </span>
        <span className="qr-ver-group">
          <span className="mono metric-flow" title={`${num.format(t.cardBytes)} B compressed card`}>
            {fmtSize(t.fhirBytes)} → <b>{t.qrL != null ? `V${t.qrL} QR` : fmtSize(t.cardBytes)}</b>
          </span>
          <span className={`zone-chip ${zone.cls}`}>{chipText}</span>
        </span>
      </div>
      <div className="comp-meter" aria-hidden="true">
        <div className="comp-track">
          <div className="comp-zones">
            <span className="comp-zone z-screen" style={{ left: 0, width: `${scale.screenPct.toFixed(2)}%` }} />
            <span
              className="comp-zone z-paper"
              style={{
                left: `${scale.screenPct.toFixed(2)}%`,
                width: `${(scale.densePct - scale.screenPct).toFixed(2)}%`,
              }}
            />
            <span
              className="comp-zone z-qrmax"
              style={{
                left: `${scale.densePct.toFixed(2)}%`,
                width: `${(scale.qrMaxPct - scale.densePct).toFixed(2)}%`,
              }}
            />
          </div>
          <i
            className="comp-ref ref-screen"
            style={{ left: `${scale.screenPct.toFixed(2)}%` }}
            title={`Comfortable phone screen (Version 25-L): ${num.format(scale.screenCap)} B`}
          />
          <i
            className="comp-ref ref-paper"
            style={{ left: `${scale.densePct.toFixed(2)}%` }}
            title={`Dense phone screen (~Version 33-L practical guideline): ${num.format(scale.denseCap)} B`}
          />
          <i
            className="comp-ref ref-qrmax"
            style={{ left: `${scale.qrMaxPct.toFixed(2)}%` }}
            title={`QR max (Version 40-L): ${num.format(scale.qrMaxCap)} B`}
          />
          <span
            className="comp-span"
            style={{ left: `${spanLeft.toFixed(2)}%`, width: `${spanWidth.toFixed(2)}%` }}
          />
          <i
            className="comp-fhir"
            style={{ left: `${fhirPct.toFixed(2)}%` }}
            title={`FHIR JSON: ${num.format(t.fhirBytes)} B`}
          />
          <i
            className="comp-deflate"
            style={{ left: `${deflatePct.toFixed(2)}%` }}
            title={`Raw DEFLATE (level 9): ${num.format(t.deflateBytes)} B`}
          />
          <i
            className="comp-card-dot"
            style={{ left: `${cardPct.toFixed(2)}%` }}
            title={`Compressed card: ${num.format(t.cardBytes)} B`}
          />
        </div>
        <div className="comp-axis">
          <span className="ax-lo">V5</span>
          <span className="ax-qr" style={{ left: `${scale.qrMaxPct.toFixed(2)}%` }}>
            V40 max
          </span>
          <span className="ax-hi">3 MB</span>
        </div>
      </div>
      <div className="qr-tile-foot">
        <a className="tile-open" href={t.viewHref}>
          Open in Viewer →
        </a>
        <a className="tile-hub" href={`codecs/${t.codec}/`}>
          Spec
        </a>
      </div>
    </article>
  );
}

function PipelineDiagram({
  hashOverhead,
  es384Overhead,
  inlineOverhead,
  fhirGenericId,
}: {
  hashOverhead: number;
  es384Overhead: number;
  inlineOverhead: number;
  fhirGenericId: number;
}) {
  const alt =
    `Verification and decode pipeline: 1. Scan QR or Open File (shc2:/ numeric QR or .shc2 file / #shc2:/b/ inline URL with 2-byte integrity check), ` +
    `2. Check Trust First (QR: +${hashOverhead} B post-quantum hash list or +${es384Overhead} B classical ES384; file or URL: +${num.format(inlineOverhead)} B inline ML-DSA-65; verified before decode with a clear alert if tampered), ` +
    `3. Run Shared FHIR Codec (fhir id ${fhirGenericId}, one 226 KiB Brotli decoder + read-only Packs in an isolated Web Worker), ` +
    `4. Standard FHIR Output (offline FHIR R4–R6 Bundle plus optional SMART Health Link chart fetch).`;

  return (
    <div className="pipeline-wrap">
      <svg
        className="pipeline-svg"
        viewBox="0 0 960 208"
        role="img"
        aria-label={alt}
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <marker
            id="pipe-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#0B63CE" />
          </marker>
        </defs>

        {/* Step 1 */}
        <rect x="4" y="10" width="214" height="188" rx="12" fill="#FFFFFF" stroke="#E2E8F0" strokeWidth="1.5" />
        <text x="18" y="38" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="11" fontWeight="700" letterSpacing="0.06em">
          STEP 1 · SCAN OR OPEN
        </text>
        <text x="18" y="62" fill="#0F172A" fontFamily="Inter, system-ui, sans-serif" fontSize="15.5" fontWeight="700">
          Scan QR or Open File
        </text>
        <text x="18" y="88" fill="#334155" fontFamily="JetBrains Mono, monospace" fontSize="11.5">
          shc2:/ numeric QR
        </text>
        <text x="18" y="108" fill="#334155" fontFamily="JetBrains Mono, monospace" fontSize="11.5">
          .shc2 file or #shc2:/b/
        </text>
        <line x1="18" y1="126" x2="204" y2="126" stroke="#F1F5F9" strokeWidth="1" />
        <text x="18" y="148" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          Compact numeric QR mode
        </text>
        <text x="18" y="168" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          + 2-byte integrity check
        </text>

        <line x1="218" y1="104" x2="246" y2="104" stroke="#0B63CE" strokeWidth="1.75" markerEnd="url(#pipe-arrow)" />

        {/* Step 2 */}
        <rect x="250" y="10" width="214" height="188" rx="12" fill="#EFF6FF" stroke="#BFDBFE" strokeWidth="1.5" />
        <text x="262" y="38" fill="#084B9E" fontFamily="Inter, system-ui, sans-serif" fontSize="11" fontWeight="700" letterSpacing="0.06em">
          STEP 2 · TRUST FIRST
        </text>
        <text x="262" y="62" fill="#0F172A" fontFamily="Inter, system-ui, sans-serif" fontSize="15.5" fontWeight="700">
          Check Trust First
        </text>
        <text x="262" y="88" fill="#334155" fontFamily="Inter, system-ui, sans-serif" fontSize="10.8" fontWeight="600">
          QR: +{hashOverhead} B hash or +{es384Overhead} B ES384
        </text>
        <text x="262" y="108" fill="#334155" fontFamily="Inter, system-ui, sans-serif" fontSize="10.8" fontWeight="600">
          File / URL: +{num.format(inlineOverhead)} B ML-DSA-65
        </text>
        <line x1="262" y1="126" x2="452" y2="126" stroke="#BFDBFE" strokeWidth="1" />
        <text x="262" y="148" fill="#0F172A" fontFamily="Inter, system-ui, sans-serif" fontSize="12" fontWeight="600">
          Verified before decode
        </text>
        <text x="262" y="168" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          Clear alert if tampered
        </text>

        <line x1="464" y1="104" x2="492" y2="104" stroke="#0B63CE" strokeWidth="1.75" markerEnd="url(#pipe-arrow)" />

        {/* Step 3 */}
        <rect x="496" y="10" width="214" height="188" rx="12" fill="#FFFFFF" stroke="#E2E8F0" strokeWidth="1.5" />
        <text x="508" y="38" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="11" fontWeight="700" letterSpacing="0.06em">
          STEP 3 · DECODE
        </text>
        <text x="508" y="62" fill="#0F172A" fontFamily="Inter, system-ui, sans-serif" fontSize="15.5" fontWeight="700">
          FHIR Codec
        </text>
        <text x="508" y="88" fill="#334155" fontFamily="JetBrains Mono, monospace" fontSize="11.5">
          fhir (id {fhirGenericId} · 226 KiB)
        </text>
        <text x="508" y="108" fill="#334155" fontFamily="JetBrains Mono, monospace" fontSize="11.5">
          + read-only Packs
        </text>
        <line x1="508" y1="126" x2="698" y2="126" stroke="#F1F5F9" strokeWidth="1" />
        <text x="508" y="148" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          No custom code per card
        </text>
        <text x="508" y="168" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          Isolated Web Worker
        </text>

        <line x1="710" y1="104" x2="738" y2="104" stroke="#0B63CE" strokeWidth="1.75" markerEnd="url(#pipe-arrow)" />

        {/* Step 4 */}
        <rect x="742" y="10" width="214" height="188" rx="12" fill="#FFFFFF" stroke="#E2E8F0" strokeWidth="1.5" />
        <text x="754" y="38" fill="#065F46" fontFamily="Inter, system-ui, sans-serif" fontSize="11" fontWeight="700" letterSpacing="0.06em">
          STEP 4 · OUTPUT
        </text>
        <text x="754" y="62" fill="#0F172A" fontFamily="Inter, system-ui, sans-serif" fontSize="15.5" fontWeight="700">
          Standard FHIR Output
        </text>
        <text x="754" y="88" fill="#334155" fontFamily="JetBrains Mono, monospace" fontSize="11.5">
          FHIR R4–R6 Bundle
        </text>
        <text x="754" y="108" fill="#334155" fontFamily="JetBrains Mono, monospace" fontSize="11.5">
          + optional linked chart
        </text>
        <line x1="754" y1="126" x2="944" y2="126" stroke="#F1F5F9" strokeWidth="1" />
        <text x="754" y="148" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          Standard JSON offline
        </text>
        <text x="754" y="168" fill="#64748B" fontFamily="Inter, system-ui, sans-serif" fontSize="12">
          SMART Health Link fetch
        </text>
      </svg>

      <ol className="pipeline-mobile">
        <li>
          <span className="pm-step">Step 1 · Scan or Open</span>
          <strong>Scan QR or Open File</strong>
          <span className="pm-detail">
            <code>shc2:/</code> numeric QR, <code>.shc2</code> file, or <code>#shc2:/b/</code> inline URL · compact
            numeric QR mode + 2-byte integrity check
          </span>
        </li>
        <li className="pm-highlight">
          <span className="pm-step">Step 2 · Trust First</span>
          <strong>Check Trust First</strong>
          <span className="pm-detail">
            QR: <code>+{hashOverhead} B</code> PQ hash list or <code>+{es384Overhead} B</code> <code>ES384</code> ·
            File / URL: <code>+{num.format(inlineOverhead)} B</code> inline <code>ML-DSA-65</code> — verified before
            decode with a clear alert if tampered
          </span>
        </li>
        <li>
          <span className="pm-step">Step 3 · Decode</span>
          <strong>FHIR Codec</strong>
          <span className="pm-detail">
            <code>fhir</code> (<code>id {fhirGenericId}</code>, 226 KiB Brotli) + read-only <b>Packs</b> · zero custom
            code per card, isolated Web Worker
          </span>
        </li>
        <li>
          <span className="pm-step">Step 4 · Output</span>
          <strong>Standard FHIR Output</strong>
          <span className="pm-detail">
            Standard FHIR R4–R6 Bundle offline + optional linked EHR record (SMART Health Link)
          </span>
        </li>
      </ol>
    </div>
  );
}

export async function homePage(opts?: {
  extensions?: MeasuredExtensionCodec[];
  demo?: DemoIssuerBundle;
}): Promise<{ html: string; rows: PersonaRow[]; summary: Record<string, unknown> }> {
  const extensions = opts?.extensions ?? [];
  const demo = opts?.demo;
  const measurements = readMeasurementsSnapshot();
  const { rows, fhirGenericId, moduleBytes, exports, imports } = await measure();
  const rootRedirectScript = buildRootRedirectScript(
    collectRootRedirectAliases({
      cycleLogSamples: rows.map((r) => r.name),
      genericSamples: FHIR_GENERIC_EXAMPLES.map((e) => e.name),
      extensions:
        extensions.length > 0
          ? extensions
          : EXTENSION_SPECS.map((spec) => ({
              name: spec.name,
              samples: measurements
                ? getMeasuredSamples(measurements, spec.name)
                : [{ name: spec.featuredSample }],
            })),
      demoIds: (demo?.cards ?? measurements?.demoCards ?? []).map((c) => c.id),
    }),
  );
  const hero = rows.find((r) => r.name === HERO)!;
  const qr = toViewerQr(hero.firstBytes, { ecLevel: "L", maxVersion: 40 });
  const v22 = capacity(22, "viewer");
  const v25 = capacity(25, "viewer");
  const v30 = capacity(30, "viewer");
  const v40 = capacity(40, "viewer");
  const ratio = Math.round(hero.bundleBytes / hero.cardBytes);
  const viewLink = `view/${toLinkText(hero.firstBytes, "#")}`;
  const heroAlt = `QR code, ${qrVersionText(qr.version, qr.ecLevel)}: a link to this site followed by the ${HERO} record as ${num.format(hero.digits.length)} digits`;

  // Showcase tiles across all codecs (live measured) on ONE shared log10 byte axis
  const sharedScale = makeSharedScale();
  const tiles = await buildShowcaseTiles({ fhirGenericId, hero, extensions, measurements });
  const totalCodecs = tiles.length;
  const domainCodecs = totalCodecs - 1;
  const allMeasuredPeak = measurements
    ? Math.max(
        ...Object.values(measurements.codecs).flatMap((c) =>
          c.samples.map((s) => Math.round(s.fhirBytes / s.cardBytes)),
        ),
      )
    : 0;
  const maxRatioAcrossCodecs = Math.max(allMeasuredPeak, ...tiles.map((t) => t.ratio), ratio);

  // Live-computed trust tier sizes from demo + extensions (with measurements fallback)
  const ipsExt = extensions.find((e) => e.name === "ips-full");
  const ipsUnsignedSample =
    ipsExt?.samples.find((s) => s.name === "us-polypharmacy-ips") ??
    measurements?.codecs["ips-full"]?.samples.find((s) => s.name === "us-polypharmacy-ips");
  const daveUnsignedSample =
    ipsExt?.samples.find((s) => s.name === "epatient-dave") ??
    measurements?.codecs["ips-full"]?.samples.find((s) => s.name === "epatient-dave");
  const oncUnsignedSample =
    ipsExt?.samples.find((s) => s.name === "oncology-traveler") ??
    measurements?.codecs["ips-full"]?.samples.find((s) => s.name === "oncology-traveler");

  const ipsHashCard =
    demo?.cards.find((c) => c.id === "ips-full/epatient-dave") ??
    measurements?.demoCards?.find((c) => c.id === "ips-full/epatient-dave");
  const oncSignedCard =
    demo?.cards.find((c) => c.id === "ips-full/oncology-traveler-mldsa") ??
    measurements?.demoCards?.find((c) => c.id === "ips-full/oncology-traveler-mldsa");
  const es384DemoCard = demo?.cards.find((c) => c.id === "ips-full/us-polypharmacy-ips");
  const es384MeasCard = measurements?.demoCards?.find((c) => c.id === "ips-full/us-polypharmacy-ips");

  const ipsUnsignedBytes = daveUnsignedSample?.cardBytes ?? 989;
  const ipsUnsignedQrL = daveUnsignedSample?.qrL ?? 23;
  const ipsHashListedBytes = ipsHashCard?.cardBytes ?? ipsUnsignedBytes + 41;
  const ipsHashListedQrL = ipsHashCard?.qrL ?? ipsUnsignedQrL;
  const hashOverhead = ipsHashListedBytes - ipsUnsignedBytes;
  const hashQrDelta = Math.max(0, ipsHashListedQrL - ipsUnsignedQrL);

  const es384UnsignedBytes = ipsUnsignedSample?.cardBytes ?? 498;
  const es384SignedBytes = es384DemoCard?.cardBytes ?? es384MeasCard?.cardBytes ?? es384UnsignedBytes + 133;
  const es384Overhead = es384SignedBytes - es384UnsignedBytes;
  const es384QrL = es384DemoCard?.qrL ?? es384MeasCard?.qrL ?? versionFor(es384SignedBytes, "viewer") ?? 18;
  const es384ViewHref = es384DemoCard ? `view/${es384DemoCard.viewerHash}` : "learn/trust/";

  const oncUnsignedBytes = oncUnsignedSample?.cardBytes ?? 292;
  const oncSignedBytes = oncSignedCard?.cardBytes ?? oncUnsignedBytes + 3347;
  const inlineOverhead = oncSignedBytes - oncUnsignedBytes;

  // Live-computed Elena Martinez Offline -> Online bound linked record stats
  const elenaCard = demo?.cards.find((c) => c.id === "ips-full/hybrid-ips-with-shlink");
  const elenaMeas = measurements?.demoCards?.find((c) => c.id === "ips-full/hybrid-ips-with-shlink");
  const elenaCardBytes = elenaCard?.cardBytes ?? elenaMeas?.cardBytes ?? 565;
  const elenaQrL = elenaCard?.qrL ?? elenaMeas?.qrL ?? 17;
  const elenaOfflineEntries = ipsUnsignedSample?.entries ?? 35;
  const elenaOfflineFhirBytes =
    ipsExt?.samples.find((s) => s.name === "us-polypharmacy-ips")?.bundleBytes ??
    measurements?.codecs["ips-full"]?.samples.find((s) => s.name === "us-polypharmacy-ips")?.fhirBytes ??
    27180;

  const elenaTarget = demo?.shlTargets.find((t) => t.id === "ips-polypharmacy-full");
  const elenaTitleMatch = elenaTarget?.title.match(/(\d+)\s+resources,\s+(\d+)\s+KB/i);
  const elenaFullResources = elenaTitleMatch ? Number(elenaTitleMatch[1]) : 100;
  const elenaFullKb = elenaTitleMatch ? Number(elenaTitleMatch[2]) : 104;
  const elenaJweFile = elenaCard?.shlPath ? demo?.files.find((f) => f.path === elenaCard.shlPath) : undefined;
  const elenaJweBytes = elenaJweFile
    ? utf8.encode(elenaJweFile.content).length
    : elenaMeas?.shlJweBytes ?? 16593;
  const elenaViewHref = elenaCard ? `view/${elenaCard.viewerHash}` : "learn/trust/";

  const heroMeas = measurements?.codecs["cycle-log"]?.samples.find((s) => s.name === HERO);
  const heroMsLabel = heroMeas?.decodeMs ? ` (${Math.max(1, Math.round(heroMeas.decodeMs))} ms)` : "";

  interface HeroSlide {
    id: string;
    label: string;
    cardBytes: number;
    bundleBytes: number;
    entries: number;
    ratio: number;
    msLabel: string;
    viewHref: string;
    qr: ReturnType<typeof toViewerQr>;
  }

  const extByName = new Map(extensions.map((e) => [e.name, e]));
  const makeExtSlide = (codecName: string, sampleName: string, label: string): HeroSlide | null => {
    const ext = extByName.get(codecName);
    const s = ext?.samples.find((x) => x.name === sampleName) ?? ext?.samples[0];
    if (!s) return null;
    const slideQr = toViewerQr(s.cardRaw, { ecLevel: "L", maxVersion: 40 });
    const m = measurements ? getMeasuredSamples(measurements, codecName).find((x) => x.name === s.name) : undefined;
    const ms = m && "decodeMs" in m && m.decodeMs ? ` (${Math.max(1, Math.round(m.decodeMs))} ms)` : "";
    return {
      id: `${codecName}/${s.name}`,
      label,
      cardBytes: s.cardBytes,
      bundleBytes: s.bundleBytes,
      entries: s.entries,
      ratio: Math.round(s.bundleBytes / s.cardBytes),
      msLabel: ms,
      viewHref: `view/${toLinkText(s.cardRaw, "#")}`,
      qr: slideQr,
    };
  };

  const cycleSlide: HeroSlide = {
    id: `cycle-log/${hero.name}`,
    label: "1-Year Menstrual Cycle Log",
    cardBytes: hero.cardBytes,
    bundleBytes: hero.bundleBytes,
    entries: hero.entries,
    ratio,
    msLabel: heroMsLabel,
    viewHref: viewLink,
    qr,
  };

  const heroSlides: HeroSlide[] = [
    makeExtSlide("ips-full", "us-polypharmacy-ips", "Emergency IPS Summary"),
    cycleSlide,
    makeExtSlide("ecg-strip", "afib", "10-Second ECG Rhythm Strip"),
    makeExtSlide("cgm-agp", "libre-14d", "14-Day CGM Glucose Trace"),
    makeExtSlide("dental-chart", "stage3-periodontitis", "32-Tooth Dental & Perio Chart"),
    makeExtSlide("pgx-cpic", "high-risk-multi", "14-Gene PGx Panel (CPIC)"),
  ].filter((x): x is HeroSlide => x !== null);
  const firstSlide = heroSlides[0] ?? cycleSlide;

  const heroCarouselScript = `(function(){
    var root=document.querySelector('[data-hero-carousel]');if(!root)return;
    var slides=Array.prototype.slice.call(root.querySelectorAll('[data-hero-slide]'));
    var dots=Array.prototype.slice.call(root.querySelectorAll('[data-hero-dot]'));
    var countEl=root.querySelector('[data-hero-count]');
    var openEl=root.querySelector('[data-hero-open]');
    var prev=root.querySelector('[data-hero-prev]');
    var next=root.querySelector('[data-hero-next]');
    if(slides.length<2)return;
    var idx=0;
    function show(n){
      idx=(n+slides.length)%slides.length;
      for(var i=0;i<slides.length;i++){
        var active=(i===idx);
        slides[i].classList.toggle('is-inactive',!active);
        slides[i].setAttribute('aria-hidden',active?'false':'true');
        var a=slides[i].querySelector('a');
        if(a)a.tabIndex=active?0:-1;
      }
      for(var j=0;j<dots.length;j++){dots[j].setAttribute('aria-selected',j===idx?'true':'false');}
      if(countEl)countEl.textContent=(idx+1)+' / '+slides.length;
      if(openEl){var href=slides[idx].getAttribute('data-view-href');if(href)openEl.setAttribute('href',href);}
    }
    if(prev)prev.addEventListener('click',function(){show(idx-1);});
    if(next)next.addEventListener('click',function(){show(idx+1);});
    dots.forEach(function(d,i){d.addEventListener('click',function(){show(i);});});
    root.addEventListener('keydown',function(e){
      if(e.key==='ArrowLeft'){e.preventDefault();show(idx-1);}
      else if(e.key==='ArrowRight'){e.preventDefault();show(idx+1);}
    });
  })();`;

  const html = renderStaticPageHtml({
    title: "SMART Health Cards Lab: portable WebAssembly codecs for clinical QR cards",
    description:
      "SMART Health Cards Lab (lab.smarthealth.cards): scan a single QR code to get a complete, standard FHIR Bundle offline via one shared FHIR Codec and read-only Packs, with optional issuer signatures and linked EHR records.",
    current: "home",
    root: "",
    headExtra: <script dangerouslySetInnerHTML={{ __html: rootRedirectScript }} />,
    css: "home.css",
    mainClass: "home",
    children: (
      <>
        <div className="hero">
          <div className="hero-text">
            <p className="eyebrow">Client-Side Clinical Records · Zero Server Storage</p>
            <h1>Rich clinical records in one scannable QR code</h1>
            <p className="lede">
              Scan a single QR code to decode a complete, standard HL7 FHIR Bundle offline — 10× to{" "}
              {num.format(maxRatioAcrossCodecs)}× smaller than JSON via one shared FHIR Codec and read-only Packs, with
              optional post-quantum signatures and encrypted SMART Health Links.
            </p>
            <p className="actions">
              <a className="button primary" href={firstSlide.viewHref}>
                Inspect Live Sample Card →
              </a>{" "}
              <a className="cta-secondary" href="compose/">
                Compose &amp; Sign a Card
              </a>{" "}
              <a className="hero-arch-link" href="#how-it-works">
                Read 4-step architecture ↓
              </a>
            </p>
            <p className="hero-disclaimer">
              Experimental R&amp;D workbench · Synthetic clinical data only · Not a published SMART specification
            </p>
          </div>
          <div className="hero-panel" data-hero-carousel="" tabIndex={0} aria-label="Live scannable card showcase">
            <div className="hero-slides-stack">
              {heroSlides.map((slide, idx) => (
                <div
                  key={slide.id}
                  className={`hero-slide${idx !== 0 ? " is-inactive" : ""}`}
                  data-hero-slide=""
                  data-view-href={slide.viewHref}
                  aria-hidden={idx !== 0 ? "true" : "false"}
                >
                  <div className="hero-panel-head">
                    <div className="hero-carousel-title">
                      <span className="hero-carousel-heading">Live Scannable Card · {slide.label}</span>
                      <div className="hero-carousel-title-row">
                        <span className="ready-pill">
                          <i className="ready-dot" aria-hidden="true" />
                          {slide.qr.version <= 25 ? "Phone-Screen Ready" : "Dense Phone QR"} · V{slide.qr.version}
                        </span>
                      </div>
                    </div>
                  </div>
                  <figure className="hero-qr qr-pedestal">
                    <div className="qr qr-pedestal-card">
                      <a
                        className="qr-link"
                        href={slide.viewHref}
                        tabIndex={idx === 0 ? 0 : -1}
                        aria-label={`Open ${slide.label} sample card in Viewer`}
                      >
                        <QrSvg qr={slide.qr} border={4} ariaHidden />
                      </a>
                    </div>
                  </figure>
                  <ol className="hero-xform" aria-label="Card transformation stages">
                    <li>
                      <span title={`${num.format(slide.cardBytes)} B compressed card`}>
                        <b>V{slide.qr.version} QR</b>
                      </span>
                    </li>
                    <li>
                      <span className="xf-arr" aria-hidden="true">
                        →
                      </span>
                      <span>FHIR Codec{slide.msLabel}</span>
                    </li>
                    <li>
                      <span className="xf-arr" aria-hidden="true">
                        →
                      </span>
                      <span>
                        <b>{fmtSize(slide.bundleBytes)}</b> FHIR R4 · {num.format(slide.entries)} resources ·{" "}
                        <b>{num.format(slide.ratio)}×</b>
                      </span>
                    </li>
                  </ol>
                </div>
              ))}
            </div>
            <div className="hero-carousel-foot">
              <div className="hero-carousel-nav">
                <button
                  type="button"
                  className="hero-carousel-btn"
                  data-hero-prev=""
                  aria-label="Previous sample card"
                >
                  ←
                </button>
                <span className="hero-carousel-count" data-hero-count="">
                  1 / {heroSlides.length}
                </span>
                <button
                  type="button"
                  className="hero-carousel-btn"
                  data-hero-next=""
                  aria-label="Next sample card"
                >
                  →
                </button>
              </div>
              <div className="hero-carousel-dots" role="tablist" aria-label="Sample cards">
                {heroSlides.map((slide, idx) => (
                  <button
                    key={slide.id}
                    type="button"
                    role="tab"
                    className="hero-carousel-dot"
                    data-hero-dot=""
                    aria-selected={idx === 0 ? "true" : "false"}
                    aria-label={slide.label}
                    title={slide.label}
                  />
                ))}
              </div>
              <a className="hero-carousel-open" data-hero-open="" href={firstSlide.viewHref}>
                Open in Viewer →
              </a>
            </div>
            <script dangerouslySetInnerHTML={{ __html: heroCarouselScript }} />
          </div>
        </div>

        <section id="idea-codecs">
          <h2>What fits in one QR code</h2>
          <p className="prose">
            Standard DEFLATE compression hits a wall on rich clinical records — an emergency IPS summary, advance
            directive, full year of daily health logs, 14-day CGM glucose trace, or 10-second ECG strip simply will not
            fit in a QR code. This lab pairs <b>one shared FHIR Codec</b> (226 KiB compressed, downloaded once) with
            read-only <b>Packs</b> for {domainCodecs} clinical specialties — small specialty additions (~8.5 KiB avg)
            layered on shared medical vocabularies fetched on demand (try the{" "}
            <a href="scan-test/">scan test</a> on your own phone).
          </p>
          <ScaleLegendBar scale={sharedScale} />
          <div className="qr-grid">
            {tiles.map((t) => (
              <ShowcaseTileCard key={t.codec} tile={t} scale={sharedScale} />
            ))}
          </div>
          <p className="actions">
            <a className="button primary" href="packs/">
              Explore Packs
            </a>{" "}
            <a className="button" href="evidence/">
              Benchmarks &amp; DEFLATE comparison
            </a>
          </p>
        </section>

        <section id="four-ideas">
          <h2>At a glance</h2>
          <div className="ideas-grid">
            <article className="idea-card">
              <span className="idea-num">OFFLINE QR</span>
              <h3>Clinical data in a QR</h3>
              <p>
                Scan with any phone camera to get a complete, standard FHIR Bundle offline — no server holds your data.
                Works across clinical summaries, vaccines, ECG strips, 14-day glucose traces, dental charts,
                pharmacogenomics, and more.
              </p>
              <a className="idea-jump" href="#how-it-works">
                See the decode pipeline ↓
              </a>
            </article>
            <article className="idea-card">
              <span className="idea-num">ONE CODEC + PACKS</span>
              <h3>10×–{num.format(maxRatioAcrossCodecs)}× smaller</h3>
              <p>
                Records shrink 10×–{num.format(maxRatioAcrossCodecs)}× compared to plain FHIR JSON — and 2–50× smaller
                than DEFLATE. One shared <b>FHIR Codec</b> opens every clinical card; anyone can publish a read-only{" "}
                <b>Pack</b> for a specialty without writing code or waiting for central approval.
              </p>
              <a className="idea-jump" href="#idea-codecs">
                See what fits in one QR ↓
              </a>
            </article>
            <article className="idea-card">
              <span className="idea-num">ISSUER TRUST</span>
              <h3>Optional signature</h3>
              <p>
                Patient-shared cards stay unsigned by default. When a clinic or lab needs to vouch for a card, choose
                post-quantum <code>ML-DSA-65</code> (<code>+{hashOverhead} B</code> via hash list, or inline in files
                and URLs) or offline QR <code>ES384</code> (<code>+{es384Overhead} B</code>) — always verified before
                decoding.
              </p>
              <a className="idea-jump" href="#idea-trust">
                Compare trust tiers ↓
              </a>
            </article>
            <article className="idea-card">
              <span className="idea-num">LINKED CHARTS</span>
              <h3>Optional linked chart</h3>
              <p>
                Start with an instant offline summary, then tap to load the full encrypted chart when online. An
                optional linked record (SMART Health Link) is cryptographically tied to the exact QR card you scanned.
              </p>
              <a className="idea-jump" href="#idea-hybrid">
                See offline → online flow ↓
              </a>
            </article>
          </div>
        </section>

        <section id="how-it-works">
          <h2>How a card is verified and decoded</h2>
          <p className="prose">
            Every card follows the same check-then-decode pipeline — whether scanned from a QR code, opened from a{" "}
            <code>.shc2</code> file or inline URL (<code>#shc2:/b/</code>), or decrypted from a linked record.
          </p>
          <PipelineDiagram
            hashOverhead={hashOverhead}
            es384Overhead={es384Overhead}
            inlineOverhead={inlineOverhead}
            fhirGenericId={fhirGenericId}
          />
          <p className="note">
            Trace real bytes end to end in <a href="learn/anatomy/">Card anatomy</a> or read the{" "}
            <a href="spec/overview/">Specification overview</a>.
          </p>
        </section>

        <section id="idea-trust">
          <p className="eyebrow">Optional Issuer Trust</p>
          <h2>Add a signature when an issuer needs to vouch for a card</h2>
          <p className="prose">
            A post-quantum <code>ML-DSA-65</code> signature is <b>{num.format(ML_DSA_65_SIG_BYTES)} bytes</b> — larger
            than the <b>{num.format(v40)}-byte</b> maximum of a single QR code. Rather than forcing one trade-off
            everywhere, the signed-card wrapper lets issuers match the signature to the transport:
          </p>
          <div className="trust-grid">
            <article className="trust-card">
              <div className="trust-head">
                <h3>Unsigned</h3>
                <span className="trust-delta mono">+0 B</span>
              </div>
              <p className="trust-badge-row">
                <span className="treat treat-neu">Patient-held · Default</span>
              </p>
              <p>
                For self-tracked and patient-shared records where no issuer signature is needed. A {CHECK_BYTES}-byte
                integrity check still catches damaged or truncated scans.
              </p>
              <p className="trust-foot mono">Fits any QR · 0 network calls</p>
            </article>
            <article className="trust-card featured">
              <div className="trust-head">
                <h3>Hash-Listed PQ</h3>
                <span className="trust-delta mono">+{num.format(hashOverhead)} B</span>
              </div>
              <p className="trust-badge-row">
                <span className="treat treat-pos">Fits in QR · Post-quantum + revocation</span>
              </p>
              <p>
                The issuer publishes card hashes in privacy-preserving lookup buckets signed with{" "}
                <code>ML-DSA-65</code>.{" "}
                <b>
                  Post-quantum authenticity plus instant revocation for just {hashOverhead} bytes (+{hashQrDelta} QR
                  version).
                </b>
              </p>
              <p className="trust-foot mono">
                IPS: {num.format(ipsUnsignedBytes)} B → {num.format(ipsHashListedBytes)} B (
                {qrVersionText(ipsHashListedQrL, "L")})
              </p>
            </article>
            <article className="trust-card">
              <div className="trust-head">
                <h3>
                  Inline Signed QR (<code>ES384</code>)
                </h3>
                <span className="trust-delta mono">+{num.format(es384Overhead)} B</span>
              </div>
              <p className="trust-badge-row">
                <span className="treat treat-caut">Offline QR · Classical (not quantum-safe)</span>
              </p>
              <p>
                Carries a {ES384_SIG_BYTES}-byte <code>ES384</code> signature verified offline using built-in browser
                WebCrypto. Clearly labeled <b>classical (not quantum-safe)</b> — proving swappable algorithms today
                while awaiting compact post-quantum QR signatures.
              </p>
              <p className="trust-foot mono">
                <a href={es384ViewHref}>
                  Emergency IPS: {num.format(es384UnsignedBytes)} B → {num.format(es384SignedBytes)} B (
                  {qrVersionText(es384QrL, "L")}) →
                </a>
              </p>
            </article>
            <article className="trust-card">
              <div className="trust-head">
                <h3>Inline Signed File / URL</h3>
                <span className="trust-delta mono">+{num.format(inlineOverhead)} B</span>
              </div>
              <p className="trust-badge-row">
                <span className="treat treat-pos">Air-gapped · Post-quantum (ML-DSA-65)</span>
              </p>
              <p>
                Carries a full {num.format(ML_DSA_65_SIG_BYTES)}-byte post-quantum <code>ML-DSA-65</code> signature
                inside downloadable <code>.shc2</code> files, inline URLs (<code>#shc2:/b/</code>), and encrypted linked
                records — verified completely offline before decoding.
              </p>
              <p className="trust-foot mono">Oncology IPS: {num.format(oncSignedBytes)} B (.shc2 / #shc2:/b/)</p>
            </article>
          </div>
          <div className="trust-callout">
            <span className="treat treat-loud">Check-then-show</span>
            <p>
              Readers always verify the signature or hash list <b>before</b> running WebAssembly. Any tampered byte,
              revoked hash, or unlisted card triggers a loud, non-dismissible warning banner — never a silent fallback.
            </p>
          </div>
          <p className="actions">
            <a className="button primary" href="learn/trust/">
              Try live &amp; tampered trust demos
            </a>{" "}
            <a className="button" href="compose/">
              Sign or hash-list in Compose
            </a>{" "}
            <a className="button" href="spec/auth/">
              Read Auth Spec
            </a>
          </p>
        </section>

        <section id="idea-hybrid">
          <p className="eyebrow">Offline Resilience · Online Depth</p>
          <h2>Self-contained offline, full EHR depth when online</h2>
          <p className="prose">
            A QR card doesn’t have to trade self-contained offline resilience and zero-server availability for full
            clinical depth. The QR summary decodes anywhere without network access or hosting dependencies, while an
            optional linked record (SMART Health Link) opens an encrypted full chart cryptographically bound to the exact
            QR card you scanned — preventing swap attacks.
          </p>
          <div className="hybrid-flow">
            <article className="hybrid-pane">
              <p className="hybrid-tag">
                <span className="treat treat-pos">Offline · Zero network</span>
              </p>
              <h3>Elena Martinez — Emergency IPS</h3>
              <p className="hybrid-stat mono">
                <b>{num.format(elenaCardBytes)} B</b> · {qrVersionText(elenaQrL, "L")} · <code>ips-full</code>
              </p>
              <p>
                Opens immediately with no connectivity into <b>{num.format(elenaOfflineEntries)} FHIR resources</b> (
                {fmtSize(elenaOfflineFhirBytes)}): 6 diagnoses, 2 high-criticality allergies, 5 active meds, recent labs
                &amp; vitals, and advance directive.
              </p>
            </article>
            <div className="hybrid-bridge" aria-hidden="true">
              <span className="bridge-arrow">→</span>
              <span className="bridge-chip">SHA-256 hash match</span>
              <span className="bridge-note">Matches QR bytes</span>
            </div>
            <article className="hybrid-pane online">
              <p className="hybrid-tag">
                <span className="treat treat-neu">Online · One tap</span>
              </p>
              <h3>Full Longitudinal EHR Chart</h3>
              <p className="hybrid-stat mono">
                <b>{num.format(elenaFullResources)} resources</b> · {num.format(elenaFullKb)} KB FHIR ·{" "}
                {fmtSize(elenaJweBytes)} JWE
              </p>
              <p>
                The linked record decrypts Elena’s <code>ML-DSA-65</code>-signed longitudinal chart (3-year labs,
                Echo/ECG/CXR reports, medication and vaccine history, and care plan) and checks that it matches her
                offline QR card.
              </p>
            </article>
          </div>
          <p className="actions">
            <a className="button primary" href={elenaViewHref}>
              Open Elena’s linked card
            </a>{" "}
            <a className="button" href="compose/">
              Compose a linked card
            </a>
          </p>
        </section>

        <section id="doors">
          <h2>Go deeper</h2>
          <div className="door-grid">
            <article className="door-card">
              <h3>Viewer &amp; tools</h3>
              <p>
                Inspect QR scans, <code>.shc2</code> files, or <code>#shc2:/b/</code> URLs, test tampered cards, compose
                signed or linked cards in your browser, and check your phone camera’s QR density limit.
              </p>
              <p className="actions">
                <a className="button small primary" href="view/">
                  Open Viewer
                </a>{" "}
                <a className="button small" href="compose/">
                  Compose
                </a>{" "}
                <a className="button small" href="packs/">
                  Pack Explorer
                </a>{" "}
                <a className="button small" href="scan-test/">
                  Scan test
                </a>
              </p>
            </article>
            <article className="door-card">
              <h3>Build with it</h3>
              <p>
                Implementation guides by role — for readers, app developers, issuers, and codec authors — plus a
                runnable browser example and <code>llms.txt</code>.
              </p>
              <p className="actions">
                <a className="button small primary" href="build/">
                  Build guides
                </a>{" "}
                <a className="button small" href="build/make/example/">
                  Run example
                </a>
              </p>
            </article>
            <article className="door-card">
              <h3>Specs &amp; evidence</h3>
              <p>
                Normative protocol specifications, executable test vectors, codec wire formats, cross-codec benchmarks,
                and MIT-licensed source on <a href={REPO}>GitHub</a>.
              </p>
              <p className="actions">
                <a className="button small primary" href="spec/">
                  Specifications
                </a>{" "}
                <a className="button small" href="evidence/">
                  Evidence
                </a>
              </p>
            </article>
          </div>
        </section>

        <section id="status">
          <h2>Status and limits</h2>
          <ul className="dense prose">
            <li>
              <b>Experimental prototype.</b> Not a published SMART specification. The <code>{SCHEME}</code> prefix and
              registry numbers are provisional.
            </li>
            <li>
              <b>Synthetic data only.</b> Every sample on this site is synthetic; real-world corpus sizes will vary.
            </li>
            <li>
              <b>Demonstration signing key.</b> Signed demo cards prove the wire mechanisms; the private key is
              committed in this repository for Compose and proves nothing about a real issuer.
            </li>
            <li>
              <b>Phone scanning.</b> Optical density varies across cameras and screens. Use the{" "}
              <a href="scan-test/">scan test</a> on your own phone; results stay locally on that device.
            </li>
          </ul>
        </section>
      </>
    ),
  });

  const summary = {
    hero: {
      name: HERO,
      digits: hero.digits.length,
      cardBytes: hero.cardBytes,
      bundleBytes: hero.bundleBytes,
      entries: hero.entries,
      qr: qr.version,
      ratio,
    },
    rows: rows.map((r) => ({
      name: r.name,
      card: r.cardBytes,
      qrL: r.qrL,
      qrM: r.qrM,
      fhir: r.bundleBytes,
      entries: r.entries,
      deflate: r.deflateBytes,
      deflateQr: r.deflateQr,
    })),
    capacity: { v22, v25, v30, v40 },
    moduleBytes,
    exports,
    imports,
  };
  return { html, rows, summary };
}
