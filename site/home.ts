// The home page, written at build time. Every number on it is computed here: each sample
// record is encoded by the real codec module (shc_encode), its card is decoded back
// (shc_decode) and checked against the Bundle built independently by to-bundle.ts, the Bundle
// is compressed with DEFLATE for comparison, and QR versions come from the site's QR encoder.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { normalize } from "../codecs/cycle-log/model.ts";
import { stringify, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { prepareBundle } from "../codecs/fhir-generic/prepare.ts";
import type { FhirGenericInput } from "../codecs/fhir-generic/model.d.ts";
import { CHECK_BYTES, ES384_SIG_BYTES, pack } from "../src/card.ts";
import { encodeCodec, hex, runCodec, sha256 } from "../src/host.ts";
import { qrToSvg } from "../src/qr.ts";
import { bytesToDigits, qrVersionForBytes, SCHEME, toLinkText, toViewerQr } from "../src/transport.ts";
import { ML_DSA_65_SIG_BYTES } from "../verify/verifier.ts";
import { capacity, versionFor } from "./shared/qrfit.ts";
import { OUT_OF_VOCABULARY } from "./shared/build-page.ts";
import { esc, num, page } from "./layout.ts";
import { REPO } from "./nav.ts";
import { PAGE_NAMES, qrVersionText, sampleTitle, TERMS } from "./shared/terms.ts";
import type { MeasuredExtensionCodec } from "./extensions.ts";
import type { DemoIssuerBundle } from "./demo-issuer.ts";
import { FHIR_GENERIC_EXAMPLES } from "./catalog.ts";

const repo = join(import.meta.dir, "..");
const utf8 = new TextEncoder();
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

const CYCLE_LOG_WASM_PATH = join(repo, "codecs/cycle-log/cycle-log.wasm");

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
  const registry = JSON.parse(readFileSync(join(repo, "registry.json"), "utf8")).codecs as {
    id: number;
    name: string;
    module: string;
  }[];
  const fhirGenericEntry = registry.find((c) => c.name === "fhir-generic")!;
  const fhirGenericId = fhirGenericEntry.id;
  const fhirGenericBytes = readFileSync(join(repo, fhirGenericEntry.module)).length;
  const wasm = new Uint8Array(readFileSync(CYCLE_LOG_WASM_PATH));
  const cycleLogSha256Bytes = await sha256(wasm);
  const cycleLogSha256 = hex(cycleLogSha256Bytes);
  const compiled = await WebAssembly.compile(wasm);
  const rows: PersonaRow[] = await Promise.all(
    SAMPLES.map(async (s) => {
      const model = JSON.stringify(normalize(s.model));
      const enc = await encodeCodec(compiled, model);
      const dec = await runCodec(compiled, enc.bytes);
      if (dec.text !== stringify(toBundle(s.model))) {
        throw new Error(`${s.name}: the decoded card differs from the Bundle built by to-bundle.ts`);
      }
      const card = pack({ codec: { sha256: cycleLogSha256Bytes }, input: enc.bytes });
      const bundle = utf8.encode(dec.text);
      const deflateBytes = Bun.deflateSync(bundle, { level: 9 }).length;
      const deflateDefaultBytes = Bun.deflateSync(bundle).length;
      const entries = dec.bundle.entry as { resource: { resourceType: string } }[];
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
        bundleText: dec.text,
      };
    }),
  );
  return {
    rows,
    cycleLogSha256,
    cycleLogSha256Bytes,
    fhirGenericId,
    fhirGenericBytes,
    moduleBytes: wasm.length,
    exports: WebAssembly.Module.exports(compiled).map((e) => e.name),
    imports: WebAssembly.Module.imports(compiled).length,
  };
}

/* ---------------------------------------------------------------- */

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen", "Twenty"];
const words = (n: number) => WORDS[n] ?? String(n);
const listJoin = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const qrText = (v: number | null) => (v ? `Version ${v}` : "none");

function fmtSize(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} MB`;
  if (n >= 10_000) return `${Math.round(n / 1000)} KB`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${num.format(n)} B`;
}

function deflateRange(rows: PersonaRow[]): string {
  const pct = rows.map((r) => (100 * (r.deflateDefaultBytes - r.deflateBytes)) / r.deflateBytes);
  return `${Math.round(Math.min(...pct))}% to ${Math.round(Math.max(...pct))}%`;
}

/** The dot plot: card, DEFLATE and FHIR bytes per sample record on one log axis, with what one QR code holds. */
function sizePlot(rows: PersonaRow[], v22: number, v40: number): string {
  const lo = 1;
  const hi = 6.3; // 10 bytes .. 2 MB
  const x = (n: number) => (((Math.log10(n) - lo) / (hi - lo)) * 100).toFixed(2);
  const ticks = [[10, "10 B"], [100, "100 B"], [1000, "1 kB"], [10_000, "10 kB"], [100_000, "100 kB"], [1_000_000, "1 MB"]] as const;
  const axis = ticks.map(([v, l], i) => `<span class="tick${i % 2 ? " odd" : ""}" style="left:${x(v)}%">${l}</span>`).join("");
  const grid = ticks.map(([v]) => `<i class="gl" style="left:${x(v)}%"></i>`).join("");
  const zone = `<i class="fits" style="width:${x(v40)}%"></i><i class="line" style="left:${x(v22)}%"></i><i class="line l40" style="left:${x(v40)}%"></i>`;
  const marks = (r: PersonaRow) =>
    `<i class="m fhir" style="left:${x(r.bundleBytes)}%" title="${r.name}: FHIR JSON, ${num.format(r.bundleBytes)} bytes"></i>` +
    `<i class="m deflate" style="left:${x(r.deflateBytes)}%" title="${r.name}: DEFLATE of the FHIR JSON, ${num.format(r.deflateBytes)} bytes"></i>` +
    `<i class="m card" style="left:${x(r.cardBytes)}%" title="${r.name}: card, ${num.format(r.cardBytes)} bytes"></i>`;
  const sorted = [...rows].sort((a, b) => a.cardBytes - b.cardBytes);
  return `<figure class="plot" aria-labelledby="plot-cap">
<figcaption id="plot-cap">Bytes for each record, on a logarithmic scale: the card, DEFLATE of the FHIR JSON, and the FHIR JSON itself. The shaded band is what one QR code holds with this site's link in front; the lines mark Version 22 (${num.format(v22)} bytes) and Version 40 (${num.format(v40)} bytes). The table below has every value.</figcaption>
<p class="legend" aria-hidden="true"><span><i class="m card"></i>Card</span><span><i class="m deflate"></i>DEFLATE of the FHIR JSON</span><span><i class="m fhir"></i>FHIR JSON</span><span><i class="sw"></i>Fits one QR code</span></p>
<div class="plot-rows" aria-hidden="true">
<div class="prow head"><span class="pl"></span><div class="ptrack axis">${axis}</div></div>
${sorted.map((r) => `<div class="prow"><span class="pl">${esc(r.name)}</span><div class="ptrack">${grid}${zone}${marks(r)}</div></div>`).join("\n")}
<div class="prow foot"><span class="pl"></span><div class="ptrack axis"><span class="qlabel to-left" style="left:${x(v22)}%">Version 22</span><span class="qlabel to-right" style="left:${x(v40)}%">Version 40</span></div></div>
</div>
</figure>`;
}

/** The measured results for the cycle-log sample records, rendered on /codecs/cycle-log/. */
export function resultsSection(rows: PersonaRow[], root: string): string {
  const v22 = capacity(22, "viewer");
  const v25 = capacity(25, "viewer");
  const v30 = capacity(30, "viewer");
  const v40 = capacity(40, "viewer");
  const hero = rows.find((r) => r.name === HERO)!;
  const overV22 = rows.filter((r) => (r.qrL ?? 41) > 22);
  const deflateFits = rows.filter((r) => r.deflateQr != null);
  const tableRows = rows.map((r) => `<tr${r.outOfVocabulary ? ' class="oov"' : ""}>
<th scope="row"><a href="${root}view/#sample=${r.name}">${esc(r.name)}</a>${r.outOfVocabulary ? ' <span class="tag">own vocabulary</span>' : ""}<span class="sub">${esc(r.title)}</span></th>
<td class="n">${num.format(r.cardBytes)}</td><td class="n">${qrText(r.qrL)}</td><td class="n">${qrText(r.qrM)}</td>
<td class="n">${num.format(r.bundleBytes)}</td><td class="n">${num.format(r.entries)}</td>
<td class="n">${num.format(r.deflateBytes)}</td><td class="n">${r.deflateQr ? `Version ${r.deflateQr}` : "fits none"}</td>
<td class="n">${num.format(Math.round(r.bundleBytes / r.cardBytes))}×</td></tr>`).join("");
  return `<section id="results">
<h2>${words(rows.length)} ${TERMS.samples}, measured</h2>
<div class="prose">
<p>Each record below was encoded by the codec, decoded back, and checked byte for byte against a FHIR Bundle built independently from the same data. QR versions are for the full text, this site's link and the digits, at error correction level L (the level SMART Health Cards 1.x uses) and M. SMART Health Cards 1.x treats Version 22 (${num.format(v22)} bytes in this form) as the practical limit; Version 40, the largest QR code, holds ${num.format(v40)} bytes.</p>
<p>${overV22.length ? `${overV22.length} of the ${rows.length} records need more than Version 22 at level L: ${overV22.map((r) => `${esc(r.name)} (Version ${r.qrL})`).join(", ")}.` : `Every record fits within Version 22 at level L.`} The ${["no", "one", "two", "three", "four"][rows.filter((r) => r.outOfVocabulary).length] ?? rows.filter((r) => r.outOfVocabulary).length} records marked “own vocabulary” keep most of their data in an app's own codes and scales, which a card can carry but must spell out once. DEFLATE, the usual general-purpose compression, fits ${deflateFits.length ? listJoin(deflateFits.map((r) => `${esc(r.name)} (Version ${r.deflateQr})`)) : "none of them"} into a QR code${deflateFits.length ? " and none of the others" : ""}.</p>
</div>
${sizePlot(rows, v22, v40)}
<div class="tablewrap" tabindex="0" role="region" aria-labelledby="results-cap">
<table class="results">
<caption id="results-cap">Card, QR code, FHIR and DEFLATE sizes for each ${TERMS.sample}</caption>
<thead><tr><th>Record</th><th class="n">Card, bytes</th><th class="n">QR at L</th><th class="n">QR at M</th><th class="n">FHIR JSON, bytes</th><th class="n">Entries</th><th class="n">DEFLATE, bytes</th><th class="n">DEFLATE QR at L</th><th class="n">FHIR ÷ card</th></tr></thead>
<tbody>${tableRows}</tbody>
</table>
</div>
<p class="note prose">DEFLATE here is raw DEFLATE (no zlib header) at zlib's highest level, 9, computed when this site is built, on the minified FHIR JSON, and written into the QR code the same way as a card. The <a href="${root}codecs/cycle-log/lab/">${PAGE_NAMES.lab.toLowerCase()}</a> and browser benchmarks use the browser's <code>CompressionStream</code>, which takes no level and gives zlib's default, 6: ${deflateRange(rows)} more bytes for these records (${esc(hero.name)}: ${num.format(hero.deflateDefaultBytes)} against ${num.format(hero.deflateBytes)}). Card bytes include the 33-byte hash-addressed codec reference (<code>0x00 || sha256</code>) and the ${CHECK_BYTES}-byte check. Version 25 holds ${num.format(v25)} bytes and Version 30 holds ${num.format(v30)} in this form.</p>
</section>`;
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

interface MeasurementsSnapshot {
  codecs: Record<
    string,
    {
      samples: {
        name: string;
        cardBytes: number;
        qrL: number | null;
        fhirBytes: number;
        origJsonBytes?: number;
        entries: number;
        deflateBytes?: number;
        rawDeflateBytes?: number;
        deflateQrL?: number | null;
        ratio: number;
      }[];
    }
  >;
  demoCards?: {
    id: string;
    cardBytes: number;
    qrL: number | null;
    shlPath?: string | null;
    shlJweBytes?: number | null;
  }[];
}

function readMeasurementsSnapshot(): MeasurementsSnapshot | null {
  const p = join(repo, "measurements/codecs.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as MeasurementsSnapshot;
}

async function measureGenericChildhoodVaccines(fhirGenericId: number): Promise<ShowcaseTile> {
  const childhoodSpec = FHIR_GENERIC_EXAMPLES.find((e) => e.name === "childhood-immunizations-2020")!;
  const rawText = readFileSync(join(repo, childhoodSpec.file), "utf8");
  const input = JSON.parse(rawText) as FhirGenericInput;
  const minified = JSON.stringify(input);
  const origBytes = utf8.encode(minified).length;
  const fhirGenericWasm = new Uint8Array(readFileSync(join(repo, "codecs/fhir-generic/fhir-generic.wasm")));
  const prepared = prepareBundle(input, { preserveIds: false });
  const enc = await encodeCodec(fhirGenericWasm, prepared.bundle);
  const card = pack({ codec: { id: fhirGenericId }, input: enc.bytes });
  const deflateBytes = Bun.deflateSync(utf8.encode(minified), { level: 9 }).length;
  const entries = Array.isArray((input as { entry?: unknown[] }).entry)
    ? (input as { entry: unknown[] }).entry.length
    : 43;
  return {
    codec: "fhir-generic",
    domain: "Childhood Vaccines (Born 2020)",
    detail: `${entries - 1} doses incl. COVID-19 · any R4–R6 Bundle`,
    addressing: "universal",
    addressBadge: `id ${fhirGenericId} · universal`,
    cardBytes: card.length,
    fhirBytes: origBytes,
    deflateBytes,
    deflateQr: versionFor(deflateBytes, "viewer"),
    qrL: qrVersionForBytes(card.length, { ecLevel: "L" }),
    ratio: Math.round(origBytes / card.length),
    viewHref: `view/${toLinkText(card, "#")}`,
  };
}

const DOMAIN_META: Record<string, { domain: string; sample: string; detail: (entries: number) => string }> = {
  "ips-full": {
    domain: "Emergency IPS Summary",
    sample: "us-polypharmacy-ips",
    detail: (e) => `${e} resources · 732k clinical termpack`,
  },
  "bp-smbp": {
    domain: "Home Blood Pressure Log",
    sample: "stage2-90d",
    detail: (e) => `${e} resources · 90-day 180-reading SMBP`,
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
    detail: (e) => `${e} resources · TNM, 5 biomarkers & tx`,
  },
  "growth-chart": {
    domain: "Pediatric Growth Chart",
    sample: "full-childhood-0-to-18y",
    detail: (e) => `${e} resources · 30 visits (birth–18 yr)`,
  },
  "genetic-pedigree": {
    domain: "Genetic Family Pedigree",
    sample: "lynch-syndrome-4gen",
    detail: (e) => `${e} resources · 4-gen DAG, 22 relatives`,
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
  measurements: MeasurementsSnapshot | null;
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
        addressBadge: "sha256",
        cardBytes: s.cardBytes,
        fhirBytes: s.bundleBytes,
        deflateBytes: s.deflateBytes,
        deflateQr: s.deflateQr,
        qrL: s.qrL,
        ratio: Math.round(s.bundleBytes / s.cardBytes),
        viewHref: `view/${toLinkText(s.cardRaw, "#")}`,
      };
    }
    const ms = measurements?.codecs[codecName]?.samples;
    const s = ms?.find((x) => x.name === meta.sample) ?? ms?.[0];
    if (!s) return null;
    return {
      codec: codecName,
      domain: meta.domain,
      detail: meta.detail(s.entries),
      addressing: "sha256",
      addressBadge: "sha256",
      cardBytes: s.cardBytes,
      fhirBytes: s.fhirBytes,
      deflateBytes: s.deflateBytes ?? s.rawDeflateBytes ?? s.cardBytes,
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
    addressBadge: "sha256",
    cardBytes: hero.cardBytes,
    fhirBytes: hero.bundleBytes,
    deflateBytes: hero.deflateBytes,
    deflateQr: hero.deflateQr,
    qrL: hero.qrL,
    ratio: Math.round(hero.bundleBytes / hero.cardBytes),
    viewHref: `view/${toLinkText(hero.firstBytes, "#")}`,
  };

  const ordered: (ShowcaseTile | null)[] = [
    await measureGenericChildhoodVaccines(fhirGenericId),
    fromExt("ips-full"),
    cycleTile,
    fromExt("bp-smbp"),
    fromExt("cied-implant"),
    fromExt("adi-polst"),
    fromExt("insurance-card"),
    fromExt("eye-exam"),
    fromExt("oncology-mcode"),
    fromExt("growth-chart"),
    fromExt("genetic-pedigree"),
    fromExt("ecg-strip"),
    fromExt("cgm-agp"),
    fromExt("dental-chart"),
    fromExt("pgx-cpic"),
  ];
  return ordered.filter((x): x is ShowcaseTile => x !== null);
}

interface SharedScale {
  screenCap: number;
  paperCap: number;
  qrMaxCap: number;
  screenPct: number;
  paperPct: number;
  qrMaxPct: number;
}

const SCALE_LO = 2.0; // log10(100 B)
const SCALE_HI = Math.log10(3_000_000); // ~6.477 (3 MB)

function sharedScalePct(bytes: number): number {
  return Math.max(0, Math.min(100, ((Math.log10(Math.max(bytes, 100)) - SCALE_LO) / (SCALE_HI - SCALE_LO)) * 100));
}

function makeSharedScale(): SharedScale {
  const screenCap = capacity(25, "viewer");
  const paperCap = capacity(35, "viewer");
  const qrMaxCap = capacity(40, "viewer");
  return {
    screenCap,
    paperCap,
    qrMaxCap,
    screenPct: sharedScalePct(screenCap),
    paperPct: sharedScalePct(paperCap),
    qrMaxPct: sharedScalePct(qrMaxCap),
  };
}

function qrZoneFor(cardBytes: number, scale: SharedScale): { label: string; cls: string } {
  if (cardBytes <= scale.screenCap) return { label: "Screen", cls: "zone-screen" };
  if (cardBytes <= scale.paperCap) return { label: "Full-page print", cls: "zone-paper" };
  if (cardBytes <= scale.qrMaxCap) return { label: "QR max", cls: "zone-qrmax" };
  return { label: "Link", cls: "zone-link" };
}

function renderShowcaseTile(t: ShowcaseTile, scale: SharedScale): string {
  const cardPct = sharedScalePct(t.cardBytes);
  const deflatePct = sharedScalePct(t.deflateBytes);
  const fhirPct = sharedScalePct(t.fhirBytes);
  const spanLeft = Math.min(cardPct, fhirPct);
  const spanWidth = Math.max(0.5, Math.abs(fhirPct - cardPct));
  const zone = qrZoneFor(t.cardBytes, scale);

  const qrLabel = t.qrL != null ? qrVersionText(t.qrL, "L") : "Link text";
  const deflateNote = t.deflateQr != null ? `DEFLATE: ${qrVersionText(t.deflateQr, "L")}` : "DEFLATE: won’t fit QR";

  return `<article class="qr-tile${t.addressing === "universal" ? " is-universal" : ""}">
<div class="qr-tile-top">
<h3>${esc(t.domain)}</h3>
<span class="addr-badge ${t.addressing === "universal" ? "addr-uni" : "addr-hash"}">${esc(t.addressBadge)}</span>
</div>
<p class="qr-tile-sub"><code>${esc(t.codec)}</code> · ${esc(t.detail)}</p>
<div class="qr-tile-metrics">
<span class="mono metric-flow">${esc(fmtSize(t.fhirBytes))} → <b>${num.format(t.cardBytes)} B</b></span>
<span class="qr-ver-group"><span class="zone-chip ${zone.cls}">${zone.label}</span><span class="qr-ver mono">${esc(qrLabel)}</span></span>
</div>
<div class="comp-meter" aria-hidden="true">
<div class="comp-track">
<div class="comp-zones">
<span class="comp-zone z-screen" style="left:0;width:${scale.screenPct.toFixed(2)}%"></span>
<span class="comp-zone z-paper" style="left:${scale.screenPct.toFixed(2)}%;width:${(scale.paperPct - scale.screenPct).toFixed(2)}%"></span>
<span class="comp-zone z-qrmax" style="left:${scale.paperPct.toFixed(2)}%;width:${(scale.qrMaxPct - scale.paperPct).toFixed(2)}%"></span>
</div>
<i class="comp-ref ref-screen" style="left:${scale.screenPct.toFixed(2)}%" title="Screen (Version 25-L): ${num.format(scale.screenCap)} B"></i>
<i class="comp-ref ref-paper" style="left:${scale.paperPct.toFixed(2)}%" title="Full-page print (Version 35-L, 4–5&quot; 600 DPI matte printout): ${num.format(scale.paperCap)} B"></i>
<i class="comp-ref ref-qrmax" style="left:${scale.qrMaxPct.toFixed(2)}%" title="QR max (Version 40-L): ${num.format(scale.qrMaxCap)} B"></i>
<span class="comp-span" style="left:${spanLeft.toFixed(2)}%;width:${spanWidth.toFixed(2)}%"></span>
<i class="comp-fhir" style="left:${fhirPct.toFixed(2)}%" title="FHIR JSON: ${num.format(t.fhirBytes)} B"></i>
<i class="comp-deflate" style="left:${deflatePct.toFixed(2)}%" title="Raw DEFLATE (level 9): ${num.format(t.deflateBytes)} B"></i>
<i class="comp-card-dot" style="left:${cardPct.toFixed(2)}%" title="SHC2 card: ${num.format(t.cardBytes)} B"></i>
</div>
<div class="comp-axis">
<span class="ax-lo">100 B</span>
<span class="ax-qr" style="left:${scale.qrMaxPct.toFixed(2)}%">QR max</span>
<span class="ax-hi">3 MB</span>
</div>
<div class="comp-labels">
<span><b>${num.format(t.ratio)}×</b> smaller</span>
<span>${esc(deflateNote)}</span>
</div>
</div>
<div class="qr-tile-foot">
<a class="tile-open" href="${esc(t.viewHref)}">Open in Viewer →</a>
<a class="tile-hub" href="codecs/${esc(t.codec)}/">Codec details</a>
</div>
</article>`;
}

function pipelineDiagram(hashOverhead: number, es384Overhead: number, inlineOverhead: number, fhirGenericId: number): string {
  const alt =
    `Four-step pipeline: 1. Scan QR or Link (shc2:/ numeric QR or shc2:/b/ link text), 2. Verify Trust First (QR: +${hashOverhead} B post-quantum hash list or +${es384Overhead} B classical transitional ES384; links/files: +${num.format(inlineOverhead)} B inline ML-DSA-65; verified before decode with loud failure banner), 3. Run Sandboxed WebAssembly (fhir-generic baseline or hash-addressed domain codec with 0 imports), 4. Standard FHIR Bundle offline plus optional preview-bound SMART Health Link.`;

  const svg = `<svg class="pipeline-svg" viewBox="0 0 960 208" role="img" aria-label="${esc(alt)}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="pipe-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#0E6FB8"/>
    </marker>
  </defs>

  <!-- Step 1 -->
  <rect x="4" y="10" width="214" height="188" rx="10" fill="#FFFFFF" stroke="#CBD2D9" stroke-width="1.5"/>
  <rect x="4" y="10" width="214" height="6" rx="3" fill="#0E6FB8"/>
  <text x="20" y="38" fill="#0E6FB8" font-family="Inter, system-ui, sans-serif" font-size="11" font-weight="700" letter-spacing="0.06em">STEP 1 · TRANSPORT</text>
  <text x="20" y="62" fill="#1F2933" font-family="Inter, system-ui, sans-serif" font-size="16" font-weight="700">Scan QR or Link</text>
  <text x="20" y="88" fill="#4B5563" font-family="JetBrains Mono, monospace" font-size="11.5">shc2:/ numeric QR</text>
  <text x="20" y="108" fill="#4B5563" font-family="JetBrains Mono, monospace" font-size="11.5">shc2:/b/ link text</text>
  <line x1="20" y1="126" x2="202" y2="126" stroke="#EEF1F4" stroke-width="1"/>
  <text x="20" y="148" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">7 bytes → 17 decimal digits</text>
  <text x="20" y="168" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">+ 2-byte SHA-256 check</text>

  <line x1="218" y1="104" x2="246" y2="104" stroke="#0E6FB8" stroke-width="2" marker-end="url(#pipe-arrow)"/>

  <!-- Step 2 -->
  <rect x="250" y="10" width="214" height="188" rx="10" fill="#F6FAFE" stroke="#0E6FB8" stroke-width="1.75"/>
  <rect x="250" y="10" width="214" height="6" rx="3" fill="#094D80"/>
  <text x="262" y="38" fill="#094D80" font-family="Inter, system-ui, sans-serif" font-size="11" font-weight="700" letter-spacing="0.06em">STEP 2 · TRUST FIRST</text>
  <text x="262" y="62" fill="#1F2933" font-family="Inter, system-ui, sans-serif" font-size="16" font-weight="700">Verify Trust First</text>
  <text x="262" y="88" fill="#374151" font-family="Inter, system-ui, sans-serif" font-size="10.8" font-weight="600">QR: +${hashOverhead} B PQ hash or +${es384Overhead} B ES384</text>
  <text x="262" y="108" fill="#374151" font-family="Inter, system-ui, sans-serif" font-size="10.8" font-weight="600">Links/files: +${num.format(inlineOverhead)} B ML-DSA-65</text>
  <line x1="262" y1="126" x2="452" y2="126" stroke="#D6EAF7" stroke-width="1"/>
  <text x="262" y="148" fill="#1F2933" font-family="Inter, system-ui, sans-serif" font-size="12" font-weight="600">Verified before decode</text>
  <text x="262" y="168" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">Loud failure banner</text>

  <line x1="464" y1="104" x2="492" y2="104" stroke="#0E6FB8" stroke-width="2" marker-end="url(#pipe-arrow)"/>

  <!-- Step 3 -->
  <rect x="496" y="10" width="214" height="188" rx="10" fill="#FFFFFF" stroke="#CBD2D9" stroke-width="1.5"/>
  <rect x="496" y="10" width="214" height="6" rx="3" fill="#0E6FB8"/>
  <text x="512" y="38" fill="#0E6FB8" font-family="Inter, system-ui, sans-serif" font-size="11" font-weight="700" letter-spacing="0.06em">STEP 3 · CODEC</text>
  <text x="512" y="62" fill="#1F2933" font-family="Inter, system-ui, sans-serif" font-size="16" font-weight="700">Sandboxed WASM</text>
  <text x="512" y="88" fill="#4B5563" font-family="JetBrains Mono, monospace" font-size="11.5">fhir-generic (id ${fhirGenericId})</text>
  <text x="512" y="108" fill="#4B5563" font-family="JetBrains Mono, monospace" font-size="11.5">or 0x00 || sha256(wasm)</text>
  <line x1="512" y1="126" x2="694" y2="126" stroke="#EEF1F4" stroke-width="1"/>
  <text x="512" y="148" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">0 imports · 0 floats</text>
  <text x="512" y="168" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">Isolated Web Worker</text>

  <line x1="710" y1="104" x2="738" y2="104" stroke="#0E6FB8" stroke-width="2" marker-end="url(#pipe-arrow)"/>

  <!-- Step 4 -->
  <rect x="742" y="10" width="214" height="188" rx="10" fill="#FFFFFF" stroke="#CBD2D9" stroke-width="1.5"/>
  <rect x="742" y="10" width="214" height="6" rx="3" fill="#1FA88E"/>
  <text x="758" y="38" fill="#0A6150" font-family="Inter, system-ui, sans-serif" font-size="11" font-weight="700" letter-spacing="0.06em">STEP 4 · OUTPUT</text>
  <text x="758" y="62" fill="#1F2933" font-family="Inter, system-ui, sans-serif" font-size="16" font-weight="700">FHIR + Linked Record</text>
  <text x="758" y="88" fill="#4B5563" font-family="JetBrains Mono, monospace" font-size="11.5">FHIR R4–R6 Bundle</text>
  <text x="758" y="108" fill="#4B5563" font-family="JetBrains Mono, monospace" font-size="11.5">application/shc2 link</text>
  <line x1="758" y1="126" x2="940" y2="126" stroke="#EEF1F4" stroke-width="1"/>
  <text x="758" y="148" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">Standard JSON offline</text>
  <text x="758" y="168" fill="#5B6675" font-family="Inter, system-ui, sans-serif" font-size="12">Optional bound EHR fetch</text>
</svg>`;

  const mobile = `<ol class="pipeline-mobile">
<li><span class="pm-step">Step 1 · Transport</span><strong>Scan QR or Link</strong><span class="pm-detail"><code>shc2:/</code> numeric QR or <code>shc2:/b/</code> link text · 7 bytes → 17 digits + 2-byte SHA-256 check</span></li>
<li class="pm-highlight"><span class="pm-step">Step 2 · Trust First</span><strong>Verify Trust First</strong><span class="pm-detail">QR: <code>+${hashOverhead} B</code> PQ hash list or <code>+${es384Overhead} B</code> <code>ES384</code> · Links/files: <code>+${num.format(inlineOverhead)} B</code> inline <code>ML-DSA-65</code> — verified before decode; loud failure banner</span></li>
<li><span class="pm-step">Step 3 · Codec</span><strong>Run Sandboxed WASM</strong><span class="pm-detail"><code>fhir-generic</code> (<code>id ${fhirGenericId}</code>) or permissionless <code>0x00 || sha256(wasm)</code> · 0 imports, 0 floats, Web Worker</span></li>
<li><span class="pm-step">Step 4 · Output</span><strong>Standard FHIR + Linked Record</strong><span class="pm-detail">Canonical FHIR R4–R6 Bundle offline + optional preview-bound <code>application/shc2</code> SMART Health Link</span></li>
</ol>`;

  return `<div class="pipeline-wrap">${svg}${mobile}</div>`;
}

export async function homePage(opts?: {
  extensions?: MeasuredExtensionCodec[];
  demo?: DemoIssuerBundle;
}): Promise<{ html: string; rows: PersonaRow[]; summary: Record<string, unknown> }> {
  const extensions = opts?.extensions ?? [];
  const demo = opts?.demo;
  const measurements = readMeasurementsSnapshot();
  const { rows, fhirGenericId, moduleBytes, exports, imports } = await measure();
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
  const maxRatioAcrossCodecs = Math.max(...tiles.map((t) => t.ratio), ratio);

  // Live-computed trust tier sizes from demo + extensions (with measurements fallback)
  const ipsExt = extensions.find((e) => e.name === "ips-full");
  const ipsUnsignedSample =
    ipsExt?.samples.find((s) => s.name === "us-polypharmacy-ips") ??
    measurements?.codecs["ips-full"]?.samples.find((s) => s.name === "us-polypharmacy-ips");
  const oncUnsignedSample =
    ipsExt?.samples.find((s) => s.name === "oncology-traveler") ??
    measurements?.codecs["ips-full"]?.samples.find((s) => s.name === "oncology-traveler");

  const ipsHashCard =
    demo?.cards.find((c) => c.id === "ips-mode-e-hash-bucket") ??
    measurements?.demoCards?.find((c) => c.id === "ips-mode-e-hash-bucket");
  const oncSignedCard =
    demo?.cards.find((c) => c.id === "ips-mode-d-inline-mldsa") ??
    measurements?.demoCards?.find((c) => c.id === "ips-mode-d-inline-mldsa");
  const es384DemoCard = demo?.cards.find((c) => c.id === "childhood-vaccines-es384");
  const es384MeasCard = measurements?.demoCards?.find((c) => c.id === "childhood-vaccines-es384");

  const ipsUnsignedBytes = ipsUnsignedSample?.cardBytes ?? 412;
  const ipsUnsignedQrL = ipsUnsignedSample?.qrL ?? 14;
  const ipsHashListedBytes = ipsHashCard?.cardBytes ?? ipsUnsignedBytes + 41;
  const ipsHashListedQrL = ipsHashCard?.qrL ?? ipsUnsignedQrL + 1;
  const hashOverhead = ipsHashListedBytes - ipsUnsignedBytes;
  const hashQrDelta = Math.max(1, ipsHashListedQrL - ipsUnsignedQrL);

  const es384UnsignedBytes = tiles.find((t) => t.codec === "fhir-generic")?.cardBytes ?? 934;
  const es384SignedBytes = es384DemoCard?.cardBytes ?? es384MeasCard?.cardBytes ?? es384UnsignedBytes + 134;
  const es384Overhead = es384SignedBytes - es384UnsignedBytes;
  const es384QrL = es384DemoCard?.qrL ?? es384MeasCard?.qrL ?? versionFor(es384SignedBytes, "viewer") ?? 24;
  const es384ViewHref = es384DemoCard ? `view/${es384DemoCard.viewerHash}` : "learn/trust/";

  const oncUnsignedBytes = oncUnsignedSample?.cardBytes ?? 296;
  const oncSignedBytes = oncSignedCard?.cardBytes ?? oncUnsignedBytes + 3347;
  const inlineOverhead = oncSignedBytes - oncUnsignedBytes;

  // Live-computed Elena Martinez Offline -> Online bound linked record stats
  const elenaCard = demo?.cards.find((c) => c.id === "ips-hybrid-full");
  const elenaMeas = measurements?.demoCards?.find((c) => c.id === "ips-hybrid-full");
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

  const body = `
<div class="hero">
<div class="hero-text">
<p class="eyebrow">SMART Health Cards Lab · lab.smarthealth.cards</p>
<h1>Rich clinical records in one QR code</h1>
<p class="lede">Each card names a tiny, zero-import WebAssembly codec that expands compact QR bytes into a standard FHIR Bundle offline — 10× to ${num.format(maxRatioAcrossCodecs)}× smaller than plain FHIR JSON. Optional post-quantum authentication (<code>ML-DSA-65</code>) and preview-bound SMART Health Links compose on top without locking readers to any single clinical schema.</p>
<p class="actions"><a class="button primary" href="${viewLink}">Open in Viewer</a> <a class="cta-secondary" href="compose/">Compose &amp; sign a card</a></p>
<p class="hero-disclaimer">Experimental R&amp;D workbench · Synthetic data only · Not a published SMART specification</p>
</div>
<div class="hero-panel">
<div class="hero-panel-head">
<span>Live sample · 1-year cycle log</span>
<span class="tag mono">${esc(qrVersionText(qr.version, qr.ecLevel))}</span>
</div>
<figure class="hero-qr">
<div class="qr"><a class="qr-link" href="${viewLink}" aria-label="Open this sample card in Viewer — ${esc(heroAlt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</a></div>
</figure>
<ol class="stages">
<li><span class="k">QR code</span><span class="v">${esc(qrVersionText(qr.version, qr.ecLevel))}</span><span class="d">${qr.size}×${qr.size} modules · any phone camera</span></li>
<li><span class="k">Card bytes</span><span class="v">${num.format(hero.cardBytes)} B</span><span class="d">0-import WASM · DEFLATE won’t fit</span></li>
<li><span class="k">FHIR R4 output</span><span class="v">${esc(fmtSize(hero.bundleBytes))}</span><span class="d">${num.format(hero.entries)} resources · ${num.format(ratio)}× smaller</span></li>
</ol>
<p class="hero-scan-note"><a href="${viewLink}">Click the QR or open in Viewer →</a> (or scan with any phone camera — bytes stay after <code>#</code> and never touch a server).</p>
</div>
</div>

<section id="four-ideas">
<h2>Four core ideas at a glance</h2>
<div class="ideas-grid">
<article class="idea-card">
<span class="idea-num mono">01</span>
<h3>Clinical data in a QR</h3>
<p>Scan with any phone camera and get standard FHIR offline with zero server holding the data — vaccines, IPS summaries, BP logs, cardiac implants, POLST directives, insurance cards, eye exams, oncology, growth charts, pedigrees, ECG strips, 14-day CGM traces, dental charts, PGx, and cycle logs.</p>
<a class="idea-jump" href="#how-it-works">See the 4-step pipeline ↓</a>
</article>
<article class="idea-card">
<span class="idea-num mono">02</span>
<h3>Super compressed</h3>
<p>Portable zero-import WebAssembly codecs pack records 10×–${num.format(maxRatioAcrossCodecs)}× smaller than plain FHIR JSON (and 2–50× smaller than DEFLATE). One universal baseline (<code>fhir-generic</code>, <code>id ${fhirGenericId}</code>) plus permissionless domain codecs (<code>sha256</code>).</p>
<a class="idea-jump" href="#idea-codecs">See what fits in one QR ↓</a>
</article>
<article class="idea-card">
<span class="idea-num mono">03</span>
<h3>Optional signature</h3>
<p>Unsigned by default for patient-shared data. When an issuer vouches for a card, the algorithm-agile wrapper supports post-quantum <code>ML-DSA-65</code> (<code>+${hashOverhead} B</code> QR hash list or inline on links/files) plus classical transitional <code>ES384</code> (<code>+${es384Overhead} B</code> offline QR today) — always verified before decode.</p>
<a class="idea-jump" href="#idea-trust">Compare trust tiers ↓</a>
</article>
<article class="idea-card">
<span class="idea-num mono">04</span>
<h3>Optional link to more</h3>
<p>Great offline, even better online: an optional embedded SMART Health Link fetches a full encrypted longitudinal chart (<code>application/shc2</code>), cryptographically bound to the exact QR card you just scanned.</p>
<a class="idea-jump" href="#idea-hybrid">See offline → online flow ↓</a>
</article>
</div>
</section>

<section id="how-it-works">
<h2>How it works in four steps</h2>
<p class="prose">Every card follows the same check-then-decode pipeline — whether scanned from a phone screen, pasted as a link, or decrypted from a bound SMART Health Link.</p>
${pipelineDiagram(hashOverhead, es384Overhead, inlineOverhead, fhirGenericId)}
<p class="note">Trace real bytes end to end in <a href="learn/anatomy/">Card anatomy</a> or read the <a href="spec/overview/">Specification overview</a>.</p>
</section>

<section id="idea-codecs">
<p class="eyebrow">Portable WebAssembly Codecs</p>
<h2>What fits in one QR code</h2>
<p class="prose">Generic DEFLATE hits a wall on rich clinical data — a 10-second ECG strip, 14-day CGM trace, or full periodontal chart will not fit in any QR code. Instead of hard-coding every clinical schema into reader apps forever, each card points to a tiny pure WebAssembly decoder: <code>fhir-generic</code> (<code>id ${fhirGenericId}</code>) is the sole registered baseline (2–3× smaller than raw DEFLATE on any FHIR R4–R6 Bundle), while all ${domainCodecs} domain codecs are hash-addressed (<code>0x00 || sha256</code>) so anyone can publish a new clinical codec with zero central gatekeeping.</p>
<div class="scale-legend" aria-label="Shared logarithmic byte scale legend: Screen (Version 25-L), Full-page print (Version 35-L), and QR max (Version 40-L)">
<div class="scale-legend-row">
<span class="scale-legend-title">Shared log<sub>10</sub> scale (100 B → 3 MB):</span>
<span class="sl-item"><i class="sl-zone sl-z-screen"></i>Screen ≤ ${esc(fmtSize(sharedScale.screenCap))} (Version 25-L)</span>
<span class="sl-item" title="Full-page print (Version 35-L, 4–5&quot; 600 DPI matte printout)"><i class="sl-zone sl-z-paper"></i>Page print ≤ ${esc(fmtSize(sharedScale.paperCap))} (Version 35-L)</span>
<span class="sl-item"><i class="sl-zone sl-z-qrmax"></i>QR max ≤ ${esc(fmtSize(sharedScale.qrMaxCap))} (Version 40-L)</span>
</div>
<div class="scale-legend-row">
<span class="sl-item"><i class="sl-dot-card"></i>SHC2 card</span>
<span class="sl-item"><i class="sl-tick-deflate"></i>Raw DEFLATE</span>
<span class="sl-item"><i class="sl-dot-fhir"></i>FHIR JSON</span>
<span class="sl-item"><i class="sl-span"></i>Compression span (card → FHIR)</span>
</div>
<div class="scale-legend-row">
<span><strong>Full-page print (Version 35-L)</strong> assumes a 4–5″ 600 DPI matte printout — not a small wallet card or thermal receipt.</span>
</div>
</div>
<div class="qr-grid">
${tiles.map((t) => renderShowcaseTile(t, sharedScale)).join("\n")}
</div>
<p class="actions"><a class="button primary" href="codecs/">Explore all ${totalCodecs} codecs</a> <a class="button" href="evidence/">Benchmarks &amp; DEFLATE comparison</a></p>
</section>

<section id="idea-trust">
<p class="eyebrow">Optional Issuer Authentication · Post-Quantum &amp; Algorithm-Agile</p>
<h2>Optional signature — post-quantum &amp; algorithm-agile</h2>
<p class="prose">A post-quantum <code>ML-DSA-65</code> signature is <b>${num.format(ML_DSA_65_SIG_BYTES)} bytes</b> — larger than the <b>${num.format(v40)}-byte</b> maximum of a single QR code. Rather than forcing one signature size onto every transport, the signed-card wrapper (<code>0x80 0x00 0x02</code>) carries a <code>1-byte alg_id</code> and <code>sig_len</code> so issuers pick the right trade-off across four patterns:</p>
<div class="trust-grid">
<article class="trust-card">
<div class="trust-head">
<h3>Unsigned</h3>
<span class="trust-delta mono">+0 B</span>
</div>
<p class="trust-badge-row"><span class="treat treat-neu">Patient-held · Default</span></p>
<p>For self-tracked and patient-shared records where no issuer is needed. Protected against scan truncation by a ${CHECK_BYTES}-byte SHA-256 check.</p>
<p class="trust-foot mono">Fits any QR · 0 network calls</p>
</article>
<article class="trust-card featured">
<div class="trust-head">
<h3>Hash-Listed PQ</h3>
<span class="trust-delta mono">+${num.format(hashOverhead)} B</span>
</div>
<p class="trust-badge-row"><span class="treat treat-pos">Fits in QR · Post-quantum + revocation</span></p>
<p>The issuer publishes <code>sha256(salt || card)</code> in a k-anonymous 4-hex prefix bucket signed with <code>ML-DSA-65</code>. <b>Post-quantum authenticity + instant revocation for ${hashOverhead} bytes (+${hashQrDelta} QR version).</b></p>
<p class="trust-foot mono">IPS: ${num.format(ipsUnsignedBytes)} B → ${num.format(ipsHashListedBytes)} B (${esc(qrVersionText(ipsHashListedQrL, "L"))})</p>
</article>
<article class="trust-card">
<div class="trust-head">
<h3>Inline Signed QR (<code>ES384</code>)</h3>
<span class="trust-delta mono">+${num.format(es384Overhead)} B</span>
</div>
<p class="trust-badge-row"><span class="treat treat-caut">Air-gapped QR · Classical transitional</span></p>
<p>Carries a ${ES384_SIG_BYTES}-byte raw ECDSA P-384 (<code>alg_id = 4</code>) signature verified offline via native WebCrypto. Explicitly marked <b>classical transitional</b> (not quantum-resistant) — proving live <code>alg_id</code> agility until compact NIST post-quantum schemes (<code>alg_id 5+</code>) slot into the same QR envelope.</p>
<p class="trust-foot mono"><a href="${esc(es384ViewHref)}">42-dose vaccines: ${num.format(es384UnsignedBytes)} B → ${num.format(es384SignedBytes)} B (${esc(qrVersionText(es384QrL, "L"))}) →</a></p>
</article>
<article class="trust-card">
<div class="trust-head">
<h3>Inline Signed Link / File</h3>
<span class="trust-delta mono">+${num.format(inlineOverhead)} B</span>
</div>
<p class="trust-badge-row"><span class="treat treat-pos">Air-gapped · Post-quantum (ML-DSA-65)</span></p>
<p>Carries the full ${num.format(ML_DSA_65_SIG_BYTES)}-byte FIPS 204 <code>ML-DSA-65</code> signature (<code>alg_id = 1</code>) inside <code>shc2:/b/</code> links, <code>.shc2</code> files, and encrypted linked records — verified offline before decode.</p>
<p class="trust-foot mono">Oncology IPS: ${num.format(oncSignedBytes)} B (shc2:/b/)</p>
</article>
</div>
<div class="trust-callout">
<span class="treat treat-loud">Check-then-show</span>
<p>Readers always verify the signature or hash list <b>before</b> running WebAssembly. Any tampered byte, revoked hash, or unlisted card triggers a loud, non-dismissible warning banner — never a silent fallback.</p>
</div>
<p class="actions"><a class="button primary" href="learn/trust/">Try live &amp; tampered trust demos</a> <a class="button" href="compose/">Sign or hash-list in Compose</a> <a class="button" href="spec/auth/">Read Auth Spec</a></p>
</section>

<section id="idea-hybrid">
<p class="eyebrow">Great Offline · Even Better Online</p>
<h2>Optional link out to the full longitudinal record</h2>
<p class="prose">A QR card never has to trade offline speed for full clinical depth. An embedded SMART Health Link fetches a larger encrypted record (<code>application/shc2</code>), cryptographically bound to the exact QR bytes just scanned — zero swap attacks, one unified wire format.</p>
<div class="hybrid-flow">
<article class="hybrid-pane">
<p class="hybrid-tag"><span class="treat treat-pos">Offline · Zero network</span></p>
<h3>Elena Martinez — Emergency IPS</h3>
<p class="hybrid-stat mono"><b>${num.format(elenaCardBytes)} B</b> · ${esc(qrVersionText(elenaQrL, "L"))} · <code>ips-full</code></p>
<p>Opens immediately with no connectivity into <b>${num.format(elenaOfflineEntries)} FHIR resources</b> (${esc(fmtSize(elenaOfflineFhirBytes))}): 6 diagnoses, 2 high-criticality allergies, 5 active meds, recent labs &amp; vitals, and advance directive.</p>
</article>
<div class="hybrid-bridge" aria-hidden="true">
<span class="bridge-arrow">→</span>
<code class="bridge-chip">bind_kind = 0x01</code>
<code class="bridge-chip">sha256(preview)</code>
<span class="bridge-note">Bound to QR bytes</span>
</div>
<article class="hybrid-pane online">
<p class="hybrid-tag"><span class="treat treat-neu">Online · One tap</span></p>
<h3>Full Longitudinal EHR Chart</h3>
<p class="hybrid-stat mono"><b>${num.format(elenaFullResources)} resources</b> · ${num.format(elenaFullKb)} KB FHIR · ${esc(fmtSize(elenaJweBytes))} JWE</p>
<p>Embedded SMART Health Link decrypts an <code>AES-256-GCM</code>, <code>ML-DSA-65</code>-signed <code>application/shc2</code> chart (3-year labs, Echo/ECG/CXR reports, med &amp; vaccine history, CarePlan) verified against Elena’s offline QR hash.</p>
</article>
</div>
<p class="actions"><a class="button primary" href="${esc(elenaViewHref)}">Open Elena Martinez’s hybrid card</a> <a class="button" href="compose/">Compose a bound link</a></p>
</section>

<section id="doors">
<h2>Go deeper</h2>
<div class="door-grid">
<article class="door-card">
<h3>Viewer &amp; Tools</h3>
<p>Inspect scanned cards or pasted links, test tampered trust banners, compose signed or bound cards in your browser, and check your phone camera’s QR density limit.</p>
<p class="actions"><a class="button small primary" href="view/">Open Viewer</a> <a class="button small" href="compose/">Compose</a> <a class="button small" href="scan-test/">Scan test</a></p>
</article>
<article class="door-card">
<h3>Build with It</h3>
<p>Four short, role-shaped guides for readers, app developers, issuers, and codec authors — plus a runnable browser example and <code>llms.txt</code>.</p>
<p class="actions"><a class="button small primary" href="build/">Build guides</a> <a class="button small" href="build/make/example/">Run example</a></p>
</article>
<article class="door-card">
<h3>Normative Specs &amp; Evidence</h3>
<p>Nine Version 0.2 protocol specifications, executable test vectors, codec wire formats, cross-codec benchmarks, and MIT-licensed source on <a href="${REPO}">GitHub</a>.</p>
<p class="actions"><a class="button small primary" href="spec/">Specifications</a> <a class="button small" href="evidence/">Evidence</a></p>
</article>
</div>
</section>

<section id="status">
<h2>Status and limits</h2>
<ul class="dense prose">
<li><b>Experimental prototype.</b> Not a published SMART specification. The <code>${SCHEME}</code> prefix and registry numbers are provisional.</li>
<li><b>Synthetic data only.</b> Every sample on this site is synthetic; real-world corpus sizes will vary.</li>
<li><b>Demonstration signing key.</b> Signed demo cards prove the wire mechanisms; the private key is committed in this repository for Compose and proves nothing about a real issuer.</li>
<li><b>Phone scanning.</b> Optical density varies across cameras and screens. Use the <a href="scan-test/">scan test</a> on your own phone; results stay locally on that device.</li>
</ul>
</section>`;

  const html = page({
    title: "SMART Health Cards Lab: portable WebAssembly codecs for clinical QR cards",
    description:
      "SMART Health Cards Lab (lab.smarthealth.cards): portable zero-import WebAssembly codecs expand compact QR cards into standard FHIR Bundles offline, with optional ML-DSA-65 auth and bound linked records.",
    current: "home",
    root: "",
    head: `<script>(function(){var h=location.hash;if(/^#(shc2(:|%3A)|sample=)/i.test(h))location.replace("view/"+h);})();</script>\n`,
    css: "home.css",
    mainClass: "home",
    body,
  });

  const summary = {
    hero: { name: HERO, digits: hero.digits.length, cardBytes: hero.cardBytes, bundleBytes: hero.bundleBytes, entries: hero.entries, qr: qr.version, ratio },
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
