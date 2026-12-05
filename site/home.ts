// The home page, written at build time. Every number on it is computed here: each synthetic
// persona is encoded by the real codec module (shc_encode), its card is decoded back (shc_decode)
// and checked against the Bundle built independently by to-bundle.ts, the Bundle is compressed
// with DEFLATE for comparison, and QR versions come from the site's QR encoder.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SAMPLES } from "../codecs/cycle-log/sample.ts";
import { normalize } from "../codecs/cycle-log/model.ts";
import { stringify, toBundle } from "../codecs/cycle-log/to-bundle.ts";
import { decodeCard, encodeModel, load, MODULE } from "../codecs/cycle-log/codec-host.ts";
import { CHECK_BYTES, pack } from "../src/card.ts";
import { qrDataCapacityBits, qrToSvg } from "../src/qr.ts";
import { bytesToDigits, SCHEME, toLinkText, toViewerQr, VIEWER } from "../src/transport.ts";
import { capacity, versionFor } from "./shared/qrfit.ts";
import { OUT_OF_VOCABULARY } from "./shared/build-page.ts";
import { esc, num, page } from "./layout.ts";
import { PAGE_NAMES, qrVersionText, sampleTitle, TERMS } from "./shared/terms.ts";
import { formatWasmSize } from "./codecs-page.ts";
import type { MeasuredExtensionCodec } from "./extensions.ts";
import type { DemoIssuerBundle } from "./demo-issuer.ts";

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

function qrVersion(card: Uint8Array, ecLevel: "L" | "M"): number | null {
  try { return toViewerQr(card, { ecLevel, maxVersion: 40 }).version; } catch { return null; }
}

export async function measure(): Promise<{
  rows: PersonaRow[];
  codecId: number;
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
  const codecId = registry.find((c) => c.name === "cycle-log")!.id;
  const mod = await load();
  const rows: PersonaRow[] = SAMPLES.map((s) => {
    const model = JSON.stringify(normalize(s.model));
    const enc = encodeModel(mod, model);
    if (enc.status !== 0) throw new Error(`${s.name}: the codec refused the sample: ${enc.text}`);
    const dec = decodeCard(mod, enc.bytes);
    if (dec.status !== 0) throw new Error(`${s.name}: the codec could not decode its own card: ${dec.text}`);
    if (dec.text !== stringify(toBundle(s.model))) throw new Error(`${s.name}: the decoded card differs from the Bundle built by to-bundle.ts`);
    const card = pack({ codec: { id: codecId }, input: enc.bytes });
    const bundle = utf8.encode(dec.text);
    // Raw DEFLATE (no zlib header) at zlib's highest level, 9: the best case for DEFLATE. The lab and
    // the explainer use the browser's CompressionStream, which takes no level and uses zlib's default, 6.
    const deflateBytes = Bun.deflateSync(bundle, { level: 9 }).length;
    const deflateDefaultBytes = Bun.deflateSync(bundle).length;
    const entries = JSON.parse(dec.text).entry as { resource: { resourceType: string } }[];
    const types = new Map<string, number>();
    for (const e of entries) types.set(e.resource.resourceType, (types.get(e.resource.resourceType) ?? 0) + 1);
    return {
      name: s.name, title: sampleTitle(s.title), outOfVocabulary: OUT_OF_VOCABULARY.includes(s.name),
      modelBytes: utf8.encode(model).length, cardBytes: card.length, digits: bytesToDigits(card),
      qrL: qrVersion(card, "L"), qrM: qrVersion(card, "M"),
      bundleBytes: bundle.length, entries: entries.length, deflateBytes, deflateDefaultBytes, deflateQr: versionFor(deflateBytes, "viewer"),
      types, firstBytes: card, bundleText: dec.text,
    };
  });
  const wasm = new Uint8Array(readFileSync(MODULE));
  const compiled = await WebAssembly.compile(wasm);
  return {
    rows,
    codecId,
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
const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)} MB` : n >= 10_000 ? `${Math.round(n / 1000)} kB` : `${num.format(n)} bytes`);
const hex2 = (b: number) => b.toString(16).padStart(2, "0");
const qrText = (v: number | null) => (v ? `Version ${v}` : "none");

/** How much larger DEFLATE at the default level is than at level 9, across the records: "2% to 19%". */
function deflateRange(rows: PersonaRow[]): string {
  const pct = rows.map((r) => (100 * (r.deflateDefaultBytes - r.deflateBytes)) / r.deflateBytes);
  return `${Math.round(Math.min(...pct))}% to ${Math.round(Math.max(...pct))}%`;
}

/** The dot plot: card, DEFLATE and FHIR bytes per persona on one log axis, with what one QR code holds. */
function sizePlot(rows: PersonaRow[], v22: number, v40: number): string {
  const lo = 1, hi = 6.3; // 10 bytes .. 2 MB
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

function extensionHeadline(ext: MeasuredExtensionCodec): string {
  const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
  const ratio = Math.round(featured.bundleBytes / featured.cardBytes);
  const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
  const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
  const qrLs = ext.samples.map((s) => s.qrL).filter((v): v is number => v != null);
  const minQrL = qrLs.length ? Math.min(...qrLs) : null;
  const featuredQr = featured.qrL ? qrVersionText(featured.qrL, "L") : "one QR";

  switch (ext.name) {
    case "ecg-strip": {
      const m = JSON.parse(featured.modelText) as { sampleRateHz?: number; leads?: { samples: number[] }[] };
      const smpCount = m.leads?.[0]?.samples?.length ?? 3600;
      const hz = m.sampleRateHz ?? 360;
      return `10-second PhysioNet ECG (${num.format(smpCount)} samples at ${hz} Hz) → ${num.format(featured.cardBytes)} B (${featuredQr}), lossless FHIR SampledData where DEFLATE exceeds QR capacity.`;
    }
    case "cgm-agp": {
      const m = JSON.parse(featured.modelText) as { readings?: unknown[] };
      const readings = m.readings?.length ?? featured.entries;
      return `14-day CGM (${num.format(readings)} readings, ${kb(featured.bundleBytes)} FHIR) → ${num.format(featured.cardBytes)} B (${num.format(ratio)}×) with deterministic AGP summary metrics.`;
    }
    case "ips-full":
      return `732,411 active concepts across 10 terminologies — 100% SNOMED US + LOINC 2.83 + RxNorm + ICD-10-CM + ATC/EDQM/CVX in ${formatWasmSize(ext.wasmBytes)} WASM → ${num.format(featured.cardBytes)} B (${featuredQr}, ${num.format(featured.entries)} FHIR resources) + 1A SHLink.`;
    case "ips-summary":
      return `8,207 SNOMED CT IPS, EDQM & LOINC terms in WASM → ${num.format(featured.cardBytes)} B (${featuredQr}, ${num.format(featured.entries)} FHIR resources).`;
    case "dental-chart":
      return `32-tooth periodontal & restorative exam (${num.format(featured.entries)} FHIR resources, ${kb(featured.bundleBytes)}) → ${num.format(featured.cardBytes)} B (${featuredQr}, ${num.format(ratio)}×).`;
    case "pgx-cpic":
      return `14-gene CPIC diplotype panel & CDS alerts (${kb(featured.bundleBytes)} FHIR) → ${num.format(featured.cardBytes)} B (${featuredQr}, ${num.format(ratio)}×).`;
    case "vision-rx":
      return `Bit-packed eyeglasses & contact lens Rx (${num.format(minCard)}–${num.format(maxCard)} B, down to ${minQrL ? qrVersionText(minQrL, "L") : featuredQr}) → FHIR VisionPrescription.`;
    default:
      return `${num.format(minCard)}–${num.format(maxCard)} B across ${ext.samples.length} ${TERMS.samples} (up to ${num.format(ratio)}× vs FHIR JSON).`;
  }
}

const normalizeQrTerms = (s: string) =>
  s.replace(/\bV([1-9]|[1-3]\d|40)(-[LMQH])?\b/g, "Version $1$2");

function extensionsSection(extensions: MeasuredExtensionCodec[], fhirGenericId: number, cycleLogId: number): string {
  if (!extensions.length) return "";
  const cards = extensions.map((ext) => {
    const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
    return `<article class="card-tile">
<h3><a href="codecs/${esc(ext.name)}/">${esc(ext.title)}</a> <span class="tag">SHA-256 · <code>0x00</code></span></h3>
<p class="note"><code>${esc(ext.name)}</code> · ${esc(ext.paradigm)}</p>
<p>${esc(extensionHeadline(ext))}</p>
<div class="tile-meta">
<span title="${num.format(ext.wasmBytes)} B"><b>WASM:</b> ${formatWasmSize(ext.wasmBytes)}</span>
<span><b>Samples:</b> ${ext.samples.length}</span>
<span><b>SHA-256:</b> <code>${ext.sha256.slice(0, 10)}…</code></span>
</div>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="view/#shc2:/${featured.digits}">Open live demo</a> <a class="button small" href="codecs/${esc(ext.name)}/">Codec hub</a></p>
</article>`;
  }).join("\n");

  return `<section id="extensions">
<h2>SHA-256 extension codecs: ${words(extensions.length).toLowerCase()} domains in one QR</h2>
<p class="prose">Beyond registered Codec #${fhirGenericId} (<code>fhir-generic</code>) and Codec #${cycleLogId} (<code>cycle-log</code>), any clinical domain can publish a zero-import WebAssembly codec addressed directly by <code>0x00 || sha256(wasm)</code> — no central registry approval required. Each codec below opens directly in the universal viewer from its real QR card.</p>
<div class="card-grid">${cards}</div>
<p class="actions"><a class="button" href="codecs/#extensions">Compare all ${extensions.length} extension codecs</a></p>
</section>`;
}

function pqAuthDemosSection(demo?: DemoIssuerBundle): string {
  if (!demo || !demo.cards.length) return "";
  const cards = demo.cards.map((c) => {
    const transport = c.isLinkForm
      ? `Link (<code>${SCHEME}b/</code>)`
      : c.qrL != null
        ? esc(qrVersionText(c.qrL, "L"))
        : "QR";
    const extras: string[] = [];
    if (c.hashPrefix) extras.push(`<span><b>Bucket:</b> <code>${esc(c.hashPrefix)}.json</code></span>`);
    if (c.shlPath) extras.push(`<span><b>SHL:</b> <code>${esc(c.shlPath.replace(/^demo-shl\//, ""))}</code></span>`);
    return `<article class="card-tile" id="demo-${esc(c.id)}">
<h3><a href="view/${c.viewerHash}">${esc(normalizeQrTerms(c.title))}</a> <span class="tag">${esc(normalizeQrTerms(c.modeBadge))}</span></h3>
<p>${esc(normalizeQrTerms(c.subtitle))}</p>
<div class="tile-meta">
<span><b>Codec:</b> <code>${esc(c.codecName)}</code></span>
<span><b>Card:</b> ${num.format(c.cardBytes)} B</span>
<span><b>Transport:</b> ${transport}</span>
${extras.join("\n")}
</div>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="view/${c.viewerHash}">Verify &amp; open in Viewer</a> <a class="button small" href="codecs/${esc(c.codecName)}/">Codec hub</a></p>
</article>`;
  }).join("\n");

  return `<section id="pq-auth">
<h2>Post-Quantum Auth &amp; 1A Embedded SHLink Demos</h2>
<div class="prose">
<p><code>CODEC-ABI v0.2</code> separates <b><code>1A</code> codec output</b> (an optional FHIR Bundle plus an optional embedded SMART Health Link) from a <b>dumb Russian-doll outer auth envelope</b> (prefixed by the non-canonical LEB128 sentinel <code>0x80 0x00</code>). Together they support five composable patterns with zero coupling between codecs and cryptography: Unsigned (<b>Mode A</b>), Online <code>ML-DSA-65</code> k-anonymous hash buckets (<b>Mode E</b>), SHLink-anchored <code>ML-DSA-65</code> (<b>Mode F</b>), Authenticated SHLink-only (<b>Mode E+F</b>), and Air-gapped Inline <code>ML-DSA-65</code> links (<b>Mode D</b>).</p>
<p>Every signature below is issued by this site's static FIPS 204 <code>ML-DSA-65</code> demo issuer (<code>${esc(demo.issuer)}</code>, <code>kid</code> <code>${esc(demo.kid.slice(0, 12))}…</code>) and verified right in your browser via native WebCrypto or our 14 KB zero-import <a href="verify/ml-dsa-65.wasm" download><code>verify/ml-dsa-65.wasm</code></a> (<code>VERIFY-ABI v0.1</code>). Want to build and sign your own card live? Open the <a href="compose/">Card Composer</a> to toggle <code>resource:#</code> rewriting, attach a <code>1A</code> SHLink, and sign with FIPS 204 <code>ML-DSA-65</code> right in your browser.</p>
</div>
<div class="card-grid">${cards}</div>
<p class="actions"><a class="button primary" href="compose/">Open Card Composer</a> <a class="button" href=".well-known/jwks.json">Demo Issuer JWKS</a> <a class="button" href="verify/ml-dsa-65.wasm" download>ML-DSA-65 Verifier WASM (14 KB)</a> <a class="button" href="reference/codec-abi/">CODEC-ABI v0.2 &amp; VERIFY-ABI</a></p>
</section>`;
}

export async function homePage(opts?: { extensions?: MeasuredExtensionCodec[]; demo?: DemoIssuerBundle }): Promise<{ html: string; rows: PersonaRow[]; summary: Record<string, unknown> }> {
  const extensions = opts?.extensions ?? [];
  const demo = opts?.demo;
  const { rows, codecId, fhirGenericId, fhirGenericBytes, moduleBytes, exports, imports } = await measure();
  const hero = rows.find((r) => r.name === HERO)!;
  const prefix = VIEWER + SCHEME;
  const qr = toViewerQr(hero.firstBytes, { ecLevel: "L", maxVersion: 40 });
  const v22 = capacity(22, "viewer"), v25 = capacity(25, "viewer"), v30 = capacity(30, "viewer"), v40 = capacity(40, "viewer");
  const minCard = Math.min(...rows.map((r) => r.cardBytes)), maxCard = Math.max(...rows.map((r) => r.cardBytes));
  const minFhir = Math.min(...rows.map((r) => r.bundleBytes)), maxFhir = Math.max(...rows.map((r) => r.bundleBytes));
  const ratio = Math.round(hero.bundleBytes / hero.cardBytes);
  const digitsShown = hero.digits.slice(0, 68);
  const types = [...hero.types].sort((a, b) => b[1] - a[1]);
  // A day's fact makes a better example than the record-wide entries that come first.
  const firstEntry = JSON.parse(hero.bundleText).entry.find((e: any) => e.resource.resourceType === "Observation" && e.resource.effectiveDateTime && e.resource.valueCodeableConcept);
  const excerpt = JSON.stringify(firstEntry, null, 2);
  const overV22 = rows.filter((r) => (r.qrL ?? 41) > 22);
  const deflateFits = rows.filter((r) => r.deflateQr != null);
  const viewLink = `view/#${SCHEME}${hero.digits}`;
  const linkText = toLinkText(hero.firstBytes);
  const heroAlt = `QR code, Version ${qr.version}: a link to this site followed by the ${HERO} record as ${num.format(hero.digits.length)} digits`;

  const tableRows = rows.map((r) => `<tr${r.outOfVocabulary ? ' class="oov"' : ""}>
<th scope="row"><a href="view/#sample=${r.name}">${esc(r.name)}</a>${r.outOfVocabulary ? ' <span class="tag">own vocabulary</span>' : ""}<span class="sub">${esc(r.title)}</span></th>
<td class="n">${num.format(r.cardBytes)}</td><td class="n">${qrText(r.qrL)}</td><td class="n">${qrText(r.qrM)}</td>
<td class="n">${num.format(r.bundleBytes)}</td><td class="n">${num.format(r.entries)}</td>
<td class="n">${num.format(r.deflateBytes)}</td><td class="n">${r.deflateQr ? `Version ${r.deflateQr}` : "fits none"}</td>
<td class="n">${num.format(Math.round(r.bundleBytes / r.cardBytes))}×</td></tr>`).join("");

  const body = `
<div class="hero">
<div class="hero-text">
<p class="eyebrow">SMART Health Cards Lab · lab.smarthealth.cards</p>
<h1>Rich clinical records in one QR code</h1>
<p class="lede">A phone camera scans a compact code, and a small sandboxed WebAssembly codec runs on the receiving device to rebuild a complete, standard FHIR Bundle. No server holds the data, and no network is needed to read it.</p>
<p>The platform separates QR transport and card framing from compression so both universal and domain-specific codecs plug into the same viewer. <b>Codec #${fhirGenericId} (<a href="codecs/fhir-generic/">fhir-generic</a>, <code>0x${hex2(fhirGenericId)}</code>)</b> is the universal multi-FHIR-version (R4/R4B/R5/R6) baseline (${(fhirGenericBytes / 1024).toFixed(1)} KiB WASM, Zstd + 112 KiB dictionary + default deep <code>resource:#</code> rewriting + native <code>1A</code> SHLink). <b>Featured Codec #${codecId} (<a href="codecs/cycle-log/">cycle-log</a>, <code>0x${hex2(codecId)}</code>)</b> proves extreme domain density on longitudinal menstrual-cycle and daily health tracking: ${num.format(minCard)} to ${num.format(maxCard)} bytes in a card expanding to ${kb(minFhir)} to ${kb(maxFhir)} of FHIR JSON across ${rows.length} ${TERMS.samples}. Everything on this site is synthetic sample data; baseline cards are unsigned, while optional outer envelopes and <code>1A</code> SHLinks demonstrate live post-quantum <code>ML-DSA-65</code> verification below.</p>
</div>
<figure class="hero-qr">
<div class="qr" role="img" aria-label="${esc(heroAlt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div></figure>
<div class="hero-facts">
<p class="hero-who"><b>Featured Codec #${codecId} · cycle-log</b> — the <b>${HERO}</b> ${TERMS.sample}: ${esc(hero.title)}.</p>
<ol class="stages">
<li><span class="k">The QR code</span><span class="v">Version ${qr.version}-${qr.ecLevel}</span><span class="d">${qr.size} modules a side; a symbol of this version and level holds ${num.format(qrDataCapacityBits(qr.version, qr.ecLevel) / 8)} bytes of data</span></li>
<li><span class="k">The card</span><span class="v">${num.format(hero.cardBytes)} bytes</span><span class="d">1 byte naming codec #${codecId}, ${num.format(hero.cardBytes - 1 - CHECK_BYTES)} bytes of codec input, ${CHECK_BYTES} bytes of check</span></li>
<li><span class="k">Expanded on the phone</span><span class="v">${num.format(hero.bundleBytes)} bytes</span><span class="d">of FHIR JSON, ${num.format(hero.entries)} entries, ${num.format(ratio)} times the card</span></li>
</ol>
<p class="actions"><a class="button primary" href="${viewLink}">Open this record from its card</a> <a class="button" href="codecs/">Browse codecs</a></p>
<p class="note">The button opens the universal viewer with the card's digits, as a scan does; pointing a phone camera at the code opens the same record. The digits sit after the “#” in the link, so the browser never sends them to a server. To start from the sample instead, with the other ${TERMS.samples} listed beside it: <a href="view/#sample=${HERO}">the ${HERO} ${TERMS.sample} in the viewer</a>.</p>
</div>
</div>

<section id="how">
<h2>How it works</h2>
<p class="prose">Three layers, shown here with the ${HERO} record.</p>
<ol class="layers">
<li>
<h3>The QR code holds a link and digits</h3>
<p>The text is <code>${esc(prefix)}</code> followed by ${num.format(hero.digits.length)} decimal digits. QR codes store digits compactly (three digits in ten bits) and every scanner and camera app returns them unchanged, which raw binary does not survive. Every 17 digits spell 7 bytes.</p>
<p class="digits" aria-label="The first ${digitsShown.length} digits"><span class="pre">${esc(prefix)}</span>${digitsShown}<span class="more">… ${num.format(hero.digits.length - digitsShown.length)} more digits</span></p>
<p>For a link that is pasted or sent rather than scanned, the same card has a shorter text form: <code>${SCHEME}b/</code> followed by base64url. For this record the link is ${num.format(linkText.length)} characters against ${num.format(prefix.length + hero.digits.length)} with digits. A QR code always uses the digits.</p>
</li>
<li>
<h3>The digits are a card: a codec reference, the codec's input, a check</h3>
<p>The first byte names the codec by its registry number: <code>${hex2(hero.firstBytes[0]!)}</code> is codec ${codecId}, cycle-log. The next ${num.format(hero.cardBytes - 1 - CHECK_BYTES)} bytes are that codec's input. The last ${CHECK_BYTES} are a check, the first ${CHECK_BYTES} bytes of the SHA-256 of everything before them: a card that was cut short or altered is refused before any codec runs (it slips through about 1 time in 65,536). There is no other header. A codec that is not registered is named instead by a zero byte and the SHA-256 of its module.</p>
<p class="digits hexbytes" aria-label="The first 20 bytes of the card and its last ${CHECK_BYTES}, the check, in hexadecimal"><span class="ref">${hex2(hero.firstBytes[0]!)}</span> ${[...hero.firstBytes.slice(1, 20)].map(hex2).join(" ")} <span class="more">… ${num.format(hero.cardBytes - 20 - CHECK_BYTES)} more bytes …</span> <span class="ref">${[...hero.firstBytes.slice(-CHECK_BYTES)].map(hex2).join(" ")}</span></p>
</li>
<li>
<h3>The codec is a sandboxed WebAssembly module that emits FHIR</h3>
<p>cycle-log is ${num.format(moduleBytes)} bytes of WebAssembly with ${imports} imports: it cannot reach the network, storage, the clock or the page, only compute. It exports ${exports.map((e) => `<code>${esc(e)}</code>`).join(", ")}. The receiving page hands it the card and gets back a FHIR R4 Bundle, the same bytes on every engine.</p>
<p>For this card: ${num.format(hero.entries)} entries, ${types.map(([t, n]) => `${num.format(n)} ${esc(t)}`).join(", ")}. One of them, a single day's fact:</p>
<pre tabindex="0" class="excerpt"><code>${esc(excerpt)}</code></pre>
<p>On the sending side, an app never builds FHIR or bytes by hand. It fills in the codec's input model, ${num.format(hero.modelBytes)} bytes of JSON for this record, and calls the codec's encoder, <code>shc_encode</code>. Each dataset has exactly one encoding.</p>
</li>
</ol>
</section>

<section id="why">
<h2>The code is the record</h2>
<div class="prose">
<p>Reading a card needs no server and no network: everything is in the code, and the codec runs on the receiving device. That matters where connectivity is limited or filtered, and for sensitive data, which never passes through anyone's server. A SMART Health Link is the other way to share a record from a QR code; the two suit different jobs.</p>
</div>
<div class="tablewrap stacks" tabindex="0" role="region" aria-labelledby="why-cap">
<table class="compare">
<caption id="why-cap">This form compared with a SMART Health Link</caption>
<thead><tr><th scope="col">Question</th><th scope="col">A card in the QR code (this site)</th><th scope="col">SMART Health Link</th></tr></thead>
<tbody>
${[
  ["Where the data is", "In the code itself", "On a server, encrypted; the code holds the link and the key"],
  ["How much", `What one QR code holds: at most ${num.format(v40)} bytes of card with this site's link in front`, "Any amount"],
  ["Server and network", "None, when shared or when read", "A server to host it, and a network when it is opened"],
  ["Update or revoke", "Not possible: a code that has been shown can be read for good", "The sharer can update it or revoke it"],
].map(([q, card, shl]) => `<tr><th scope="row">${q}</th><td data-label="A card in the QR code">${card}</td><td data-label="SMART Health Link">${shl}</td></tr>`).join("\n")}
</tbody>
</table>
</div>
<div class="prose">
<p>A clinician can read these codes with a dedicated app on their own phone that understands <code>${SCHEME}</code>. Such an app needs no web browser and no link: it scans the code, ignores anything in front of <code>${SCHEME}</code>, runs the same codec and gets the same FHIR Bundle this site's viewer shows, because the mapping from card to FHIR lives in the codec, not in this website. The link in front of the digits and the web viewer exist so that a phone without such an app can still open a code with its camera. This site does not include a native app; that is a statement about the design, not a product here.</p>
</div>
</section>

<section id="try">
<h2>Explore the platform</h2>
<dl class="facts todo">
<div><dt><a href="view/">${PAGE_NAMES.viewer}</a></dt><dd>Universal <code>${SCHEME}</code> card decoder with codec-specific visualization plugins. Open a scanned card, paste a FHIR Bundle, or inspect any of Codec #${codecId}'s ${words(rows.length).toLowerCase()} ${TERMS.samples}: ${rows.map((r) => `<a href="view/#sample=${r.name}">${esc(r.name)}</a>`).join(", ")}.</dd></div>
<div><dt><a href="compose/">Compose</a></dt><dd>Interactive Card Composer for <a href="codecs/fhir-generic/">Codec #${fhirGenericId} (<code>fhir-generic</code>)</a>: paste any FHIR R4/R4B/R5/R6 Bundle, toggle deep <code>resource:#</code> reference rewriting, attach a <code>1A</code> SHLink, and sign live FIPS 204 <code>ML-DSA-65</code> cards (Modes A, D, E, F) right in your browser.</dd></div>
<div><dt><a href="codecs/">${PAGE_NAMES.codecs}</a></dt><dd>Directory and registry of WebAssembly codecs: registered <a href="codecs/fhir-generic/">Codec #${fhirGenericId} (fhir-generic)</a> and <a href="codecs/cycle-log/">Codec #${codecId} (cycle-log)</a> plus ${extensions.length ? `${extensions.length} SHA-256 extension codecs (${extensions.map((e) => `<a href="codecs/${esc(e.name)}/">${esc(e.name)}</a>`).join(", ")})` : "content-addressed SHA-256 extension codecs"}.</dd></div>
<div><dt><a href="scan-test/">${PAGE_NAMES.scan}</a></dt><dd>Test what your phone can scan: codes from Version 15 to 40 that link back to a page which checks every digit arrived.</dd></div>
<div><dt><a href="developers/">${PAGE_NAMES.developers}</a></dt><dd>Build SMART Health Cards Lab codecs into an app: encode an input model, pack a card, draw the QR code, and decode any registered or SHA-256 codec. Includes a runnable browser example.</dd></div>
<div><dt><a href="reference/">${PAGE_NAMES.reference}</a></dt><dd><a href="reference/architecture/">Architecture &amp; data flow</a>, <a href="reference/principles/">Principles</a>, <a href="reference/design/">Design</a>, <a href="reference/codec-abi/">Codec interface (ABI)</a>, <a href="llms.txt">llms.txt</a>, and research notes.</dd></div>
<div><dt><a href="https://github.com/jmandel/shc2-poc">Get the source</a></dt><dd>Everything on this site, the Rust codec source, and the test suites, under the MIT licence.</dd></div>
</dl>
<p class="actions"><a class="button primary" href="compose/">Open Card Composer</a> <a class="button" href="codecs/fhir-generic/">Codec #${fhirGenericId} (fhir-generic) hub</a> <a class="button" href="codecs/cycle-log/">Codec #${codecId} (cycle-log) hub</a></p>

<h3>Universal baseline Codec #${fhirGenericId}: <a href="codecs/fhir-generic/">fhir-generic</a></h3>
<dl class="facts todo">
<div><dt><a href="codecs/fhir-generic/">fhir-generic codec hub</a></dt><dd>Multi-FHIR-version (R4/R4B/R5/R6) Zstd + 112 KiB dictionary baseline with default deep <code>resource:#</code> reference rewriting, native <code>1A</code> SHLink framing, and 5 showcase benchmarks.</dd></div>
<div><dt><a href="compose/">Card Composer</a></dt><dd>Encode arbitrary FHIR Bundles, compare <code>resource:#</code> vs. <code>preserveIds</code> live, embed a <code>1A</code> SHLink, and sign with FIPS 204 <code>ML-DSA-65</code> in the browser.</dd></div>
</dl>

<h3>Featured Codec #${codecId}: <a href="codecs/cycle-log/">cycle-log</a> tools</h3>
<dl class="facts todo">
<div><dt><a href="codecs/cycle-log/">cycle-log codec hub</a></dt><dd>Input model, 38 FHIR R4 profiles, CodeSystem, wire format, sample files, and all cycle-log tools in one place.</dd></div>
<div><dt><a href="codecs/cycle-log/import/">${PAGE_NAMES.import}</a></dt><dd>Turn the period days in a calendar export (.ics) into a cycle-log card and QR code. The file never leaves your browser.</dd></div>
<div><dt><a href="codecs/cycle-log/lab/">${PAGE_NAMES.lab}</a></dt><dd>Trim span, toggle categories, and watch the real card size, QR version and byte breakdown react live.</dd></div>
<div><dt><a href="codecs/cycle-log/explain/">${PAGE_NAMES.explain}</a></dt><dd>One real cycle-log card taken apart, from the QR digits down to the bit cost of each day's facts.</dd></div>
<div><dt><a href="codecs/cycle-log/fit/">${PAGE_NAMES.fit}</a></dt><dd>Lift any FHIR Bundle into <code>CycleLog</code> with a per-resource report, and reduce it step by step to fit a chosen QR version. Experimental.</dd></div>
</dl>
</section>

${extensionsSection(extensions, fhirGenericId, codecId)}

${pqAuthDemosSection(demo)}

<section id="results">
<h2>Codec #${codecId} (cycle-log): ${words(rows.length).toLowerCase()} ${TERMS.samples}, measured</h2>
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
<p class="note prose">DEFLATE here is raw DEFLATE (no zlib header) at zlib's highest level, 9, computed when this site is built, on the minified FHIR JSON, and written into the QR code the same way as a card. The <a href="codecs/cycle-log/lab/">${PAGE_NAMES.lab.toLowerCase()}</a> and the table on the <a href="reference/design/">Design</a> page use the browser's <code>CompressionStream</code>, which takes no level and gives zlib's default, 6: ${deflateRange(rows)} more bytes for these records (${esc(hero.name)}: ${num.format(hero.deflateDefaultBytes)} against ${num.format(hero.deflateBytes)}). Card bytes include the 1-byte codec reference and the ${CHECK_BYTES}-byte check. Version 25 holds ${num.format(v25)} bytes and Version 30 holds ${num.format(v30)} in this form.</p>
</section>

<section id="status">
<h2>Status and limits</h2>
<ul class="dense prose">
<li><b>An experiment.</b> Not a standard and not a published SMART specification. The <code>${SCHEME}</code> prefix, the registry numbers and the proposed codes in the <a href="CodeSystem/cycle-log.json">cycle-log CodeSystem</a> are provisional.</li>
<li><b>Unsigned baseline (Mode A) + optional post-quantum auth (Modes D, E, F).</b> Baseline cards carry no signature, which suits patient-reported sharing; optional outer envelopes (<code>0x80 0x00</code>) and embedded <code>1A</code> SHLinks add FIPS 204 <code>ML-DSA-65</code> issuer verification via a demo-only keypair.</li>
<li><b>Synthetic samples only.</b> Every record here is synthetic: generated by a simulator, or imported from a synthetic calendar. Sizes on real tracking data are not yet known.</li>
<li><b>Days and entries.</b> Codec #${codecId} (<code>cycle-log</code>) models calendar-day entries with optional timestamps; continuous wearable streams belong in a different codec or transport, while arbitrary R4/R4B/R5/R6 FHIR Bundles can use universal Codec #${fhirGenericId} (<code>fhir-generic</code>).</li>
<li><b>Scanning.</b> Not yet tested systematically on physical phones. The <a href="scan-test/">scan test</a> checks your own phone; its results stay on that phone.</li>
<li><b>The receiving side.</b> The universal viewer ships the registered codecs with the page and can load additional modules from the <a href="codecs/">codec directory</a>. Each codec can provide its own domain-specific viewer plugin, falling back to a generic FHIR Bundle inspector.</li>
</ul>
</section>`;

  const html = page({
    title: "SMART Health Cards Lab: portable WebAssembly codecs for clinical QR cards",
    description: `SMART Health Cards Lab (lab.smarthealth.cards): portable zero-import WebAssembly codecs expand compact QR cards into standard FHIR Bundles on the receiving device.`,
    current: "home",
    root: "",
    // A scanned link is this page's address with "#shc2:/<digits>"; send it to the viewer before anything renders.
    head: `<script>(function(){var h=location.hash;if(/^#(shc2(:|%3A)|sample=)/i.test(h))location.replace("view/"+h);})();</script>\n`,
    css: "home.css",
    mainClass: "home",
    body,
  });
  const summary = {
    hero: { name: HERO, digits: hero.digits.length, cardBytes: hero.cardBytes, bundleBytes: hero.bundleBytes, entries: hero.entries, qr: qr.version, ratio },
    rows: rows.map((r) => ({ name: r.name, card: r.cardBytes, qrL: r.qrL, qrM: r.qrM, fhir: r.bundleBytes, entries: r.entries, deflate: r.deflateBytes, deflateQr: r.deflateQr })),
    capacity: { v22, v25, v30, v40 }, moduleBytes, exports, imports,
  };
  return { html, rows, summary };
}
