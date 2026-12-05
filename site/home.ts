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

/** The extension codecs as one compact table: what each packs, its featured card, and a link that opens it. */
function extensionsSection(extensions: MeasuredExtensionCodec[]): string {
  if (!extensions.length) return "";
  const rowsHtml = extensions.map((ext) => {
    const f = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
    return `<tr><th scope="row"><a href="codecs/${esc(ext.name)}/">${esc(ext.title)}</a></th>
<td class="n" data-label="Card">${num.format(f.cardBytes)} bytes</td><td class="n" data-label="Expands to">${kb(f.bundleBytes)} of FHIR</td>
<td data-label="Try it"><a href="view/#shc2:/${f.digits}">Open in the viewer</a></td></tr>`;
  }).join("\n");
  return `<div class="tablewrap stacks" tabindex="0" role="region" aria-labelledby="ext-cap">
<table class="compare">
<caption id="ext-cap">${words(extensions.length)} codecs named by hash, each with one sample card</caption>
<thead><tr><th scope="col">Codec</th><th scope="col" class="n">Card</th><th scope="col" class="n">Expands to</th><th scope="col">Try it</th></tr></thead>
<tbody>${rowsHtml}</tbody>
</table>
</div>`;
}

/** One sentence naming the live examples of a card that carries a SMART Health Link. */
function linkExamples(demo?: DemoIssuerBundle): string {
  const items = (["ips-hybrid-full", "cgm-hybrid-14d"] as const)
    .map((id) => demo?.cards.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => !!c);
  if (!items.length) return "";
  const text: Record<string, string> = {
    "ips-hybrid-full": "a patient summary whose link opens the full longitudinal record",
    "cgm-hybrid-14d": "three days of glucose readings whose link opens the full 14-day trace",
  };
  return `<p>Examples: ${items.map((c) => `<a href="view/${c.viewerHash}">${text[c.id]}</a> (${num.format(c.cardBytes)}-byte card)`).join("; ")}.</p>`;
}

/** Signing in plain words: the three ways an issuer can sign, each with one live example. */
function signingSection(demo?: DemoIssuerBundle): string {
  if (!demo || !demo.cards.length) return "";
  const pick = (id: string) => demo.cards.find((c) => c.id === id);
  const open = (id: string, label: string) => {
    const c = pick(id);
    return c ? `<a href="view/${c.viewerHash}">${label}</a> (${num.format(c.cardBytes)}-byte card)` : "";
  };
  const ways: [string, string, string, string][] = [
    ["A published list of hashes",
      "The issuer publishes signed lists of the hashes of the cards it has issued. The viewer looks this card's hash up on the issuer's site.",
      "About 40 bytes in the card. Needs a network. The issuer can revoke a card by dropping its hash.",
      open("ips-mode-e-hash-bucket", "A signed patient summary")],
    ["A signature behind the link",
      "The card carries a SMART Health Link to a signed SHC2 card (direct or via a manifest) whose signature also commits to this QR card's hash.",
      "Nothing beyond the link. Needs a network.",
      open("ips-hybrid-full", "A summary with its full record")],
    ["A signature in the card",
      "The whole signature travels with the card and is checked on the device.",
      "3,309 bytes: too large for a QR code, so this form is a link to paste or send. Works offline.",
      open("ips-mode-d-inline-mldsa", "A signed link")],
  ];
  const linkOnly = pick("authenticated-shlink-only");
  return `<section id="signing">
<h2>Signing</h2>
<div class="prose">
<p>A card is unsigned unless an issuer signs it. Unsigned suits a record that a patient shares about themselves. Where the reader needs to know who issued a card, the issuer can sign it in one of three ways. All three use ML-DSA-65, a signature scheme designed to hold up against quantum computers, and the viewer checks the signature in the browser.</p>
</div>
<div class="tablewrap stacks" tabindex="0" role="region" aria-labelledby="sign-cap">
<table class="compare">
<caption id="sign-cap">Three ways to sign a card</caption>
<thead><tr><th scope="col">Way</th><th scope="col">How it works</th><th scope="col">Cost</th><th scope="col">Example</th></tr></thead>
<tbody>
${ways.map(([w, how, cost, ex]) => `<tr><th scope="row">${w}</th><td data-label="How it works">${how}</td><td data-label="Cost">${cost}</td><td data-label="Example">${ex}</td></tr>`).join("\n")}
</tbody>
</table>
</div>
<div class="prose">
<p>${linkOnly ? `The first two combine: <a href="view/${linkOnly.viewerHash}">a card that holds only a link</a>, whose address and key are checked against the issuer's list before anything is fetched. ` : ""}Every example is signed by this site's demonstration key (<a href=".well-known/jwks.json">public key</a>). To sign a card of your own, use <a href="compose/">Compose</a>; the byte layouts are in the <a href="reference/signing/">signing &amp; SHLinks specification</a>.</p>
</div>
</section>`;
}

/** The measured results for the cycle-log sample records, for the codec's own page. `root` is the path to the site root. */
export function resultsSection(rows: PersonaRow[], root: string): string {
  const v22 = capacity(22, "viewer"), v25 = capacity(25, "viewer"), v30 = capacity(30, "viewer"), v40 = capacity(40, "viewer");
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
<p class="note prose">DEFLATE here is raw DEFLATE (no zlib header) at zlib's highest level, 9, computed when this site is built, on the minified FHIR JSON, and written into the QR code the same way as a card. The <a href="${root}codecs/cycle-log/lab/">${PAGE_NAMES.lab.toLowerCase()}</a> and the table on the <a href="${root}reference/design/">Design</a> page use the browser's <code>CompressionStream</code>, which takes no level and gives zlib's default, 6: ${deflateRange(rows)} more bytes for these records (${esc(hero.name)}: ${num.format(hero.deflateDefaultBytes)} against ${num.format(hero.deflateBytes)}). Card bytes include the 1-byte codec reference and the ${CHECK_BYTES}-byte check. Version 25 holds ${num.format(v25)} bytes and Version 30 holds ${num.format(v30)} in this form.</p>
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
<p class="lede">A phone scans a QR code and gets a full health record as standard FHIR, with no server holding the data and no network needed to read it. A card can also be signed by its issuer, and can carry a SMART Health Link to a larger record.</p>
<p>This is an experiment, not a SMART specification. Every record on the site is synthetic.</p>
</div>
<figure class="hero-qr">
<div class="qr" role="img" aria-label="${esc(heroAlt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div></figure>
<div class="hero-facts">
<p class="hero-who">The code on this page is a sample record: ${esc(hero.title)}.</p>
<ol class="stages">
<li><span class="k">The QR code</span><span class="v">Version ${qr.version}-${qr.ecLevel}</span><span class="d">${qr.size} modules a side, a size phone cameras read easily</span></li>
<li><span class="k">The card inside it</span><span class="v">${num.format(hero.cardBytes)} bytes</span><span class="d">the record, packed by a codec built for this kind of data</span></li>
<li><span class="k">Expanded on the phone</span><span class="v">${num.format(hero.bundleBytes)} bytes</span><span class="d">of FHIR JSON, ${num.format(hero.entries)} entries, ${num.format(ratio)} times the card</span></li>
</ol>
<p class="actions"><a class="button primary" href="${viewLink}">Open this record from its card</a></p>
<p class="note">Pointing a phone camera at the code opens the same record. The card sits after the “#” in the link, so the browser never sends it to a server.</p>
</div>
</div>

<section id="features">
<h2>What the lab shows</h2>
<dl class="facts todo">
<div><dt><a href="#how">A record in the code</a></dt><dd>The QR code holds the record itself, packed small. A codec on the reading device expands it to FHIR.</dd></div>
<div><dt><a href="#codecs">Codecs for any kind of record</a></dt><dd>One general codec takes any FHIR Bundle. Codecs built for one kind of record pack far tighter, and anyone can publish one.</dd></div>
<div><dt><a href="#links">A SMART Health Link in the card</a></dt><dd>The code shows a summary at once, offline. With a network, a link inside the card opens the full record.</dd></div>
<div><dt><a href="#signing">Signing</a></dt><dd>An issuer can sign a card three ways, with a signature scheme designed to hold up against quantum computers.</dd></div>
</dl>
</section>

<section id="how">
<h2>A record in the code</h2>
<ol class="layers">
<li>
<h3>The QR code holds a link and digits</h3>
<p>The link is this site's address, so any phone camera can open the code. The digits after it are the card: ${num.format(hero.digits.length)} of them for the record above.</p>
</li>
<li>
<h3>The card names a codec and carries its input</h3>
<p>The first byte says which codec reads the card. The rest is that codec's input, then a 2-byte check that catches a cut or altered card.</p>
</li>
<li>
<h3>The codec expands the card to FHIR</h3>
<p>A codec is a small WebAssembly program. It can only compute: it has no access to the network, storage or the page. It turns the card into a FHIR Bundle, the same bytes on every device.</p>
</li>
</ol>
<p class="prose">In detail: <a href="codecs/cycle-log/explain/">${PAGE_NAMES.explain.toLowerCase()}</a>, one real card taken apart byte by byte, and <a href="reference/architecture/">architecture &amp; data flow</a>.</p>
</section>

<section id="codecs">
<h2>Codecs for any kind of record</h2>
<div class="prose">
<p>Two codecs have short registry numbers. <a href="codecs/fhir-generic/">fhir-generic</a> (codec ${fhirGenericId}) packs any FHIR Bundle, R4 to R6, with general-purpose compression tuned for FHIR. <a href="codecs/cycle-log/">cycle-log</a> (codec ${codecId}) is built for menstrual-cycle and daily health tracking: its ${rows.length} sample records take ${num.format(minCard)} to ${num.format(maxCard)} bytes as cards and expand to between ${kb(minFhir)} and ${kb(maxFhir)} of FHIR.</p>
<p>Any other codec is named in the card by the SHA-256 hash of its program, so publishing one needs nobody's approval. ${words(extensions.length)} examples:</p>
</div>
${extensionsSection(extensions)}
<p class="actions"><a class="button" href="codecs/">All codecs</a> <a class="button" href="compose/">Pack your own FHIR Bundle</a></p>
</section>

<section id="links">
<h2>A SMART Health Link in the card</h2>
<div class="prose">
<p>A card in a QR code and a SMART Health Link are two ways to share a record from a code. They suit different jobs.</p>
</div>
<div id="why" class="tablewrap stacks" tabindex="0" role="region" aria-labelledby="why-cap">
<table class="compare">
<caption id="why-cap">A card compared with a SMART Health Link</caption>
<thead><tr><th scope="col">Question</th><th scope="col">A card in the QR code</th><th scope="col">SMART Health Link</th></tr></thead>
<tbody>
${[
  ["Where the data is", "In the code itself", "On a server, encrypted; the code holds the link and the key"],
  ["How much", `What one QR code holds: at most ${num.format(v40)} bytes of card`, "Any amount"],
  ["Server and network", "None, when shared or when read", "A server to host it, and a network when it is opened"],
  ["Update or revoke", "Not possible: a code that has been shown can be read for good", "The sharer can update it or revoke it"],
].map(([q, card, shl]) => `<tr><th scope="row">${q}</th><td data-label="A card in the QR code">${card}</td><td data-label="SMART Health Link">${shl}</td></tr>`).join("\n")}
</tbody>
</table>
</div>
<div class="prose">
<p>A card can do both. Any codec can return a SMART Health Link next to, or instead of, the FHIR it expands. The reader sees the summary from the code straight away and can follow the link for the rest.</p>
${linkExamples(demo)}
</div>
</section>

${signingSection(demo)}

<section id="try">
<h2>Where to go</h2>
<dl class="facts todo">
<div><dt><a href="view/">${PAGE_NAMES.viewer}</a></dt><dd>Open a scanned card or any sample record, and check its signature.</dd></div>
<div><dt><a href="compose/">Compose</a></dt><dd>Paste a FHIR Bundle, pack it into a card, add a SMART Health Link, and sign it, all in the browser.</dd></div>
<div><dt><a href="codecs/">${PAGE_NAMES.codecs}</a></dt><dd>Every codec with its samples, sizes and tools. The cycle-log page has the measured results for its ${rows.length} sample records.</dd></div>
<div><dt><a href="scan-test/">${PAGE_NAMES.scan}</a></dt><dd>Find out how large a code your phone can scan.</dd></div>
<div><dt><a href="developers/">${PAGE_NAMES.developers}</a></dt><dd>Use the codecs in an app: encode, draw the QR code, decode. With a runnable example.</dd></div>
<div><dt><a href="reference/">${PAGE_NAMES.reference}</a></dt><dd>Card format, codec interface, signing &amp; SHLinks, architecture, principles, and research notes.</dd></div>
<div><dt><a href="https://github.com/jmandel/shc2-poc">Get the source</a></dt><dd>The site, the codecs' Rust source and the tests, under the MIT licence.</dd></div>
</dl>
</section>

<section id="status">
<h2>Status and limits</h2>
<ul class="dense prose">
<li><b>An experiment.</b> Not a standard and not a published SMART specification. The <code>${SCHEME}</code> prefix and the registry numbers are provisional.</li>
<li><b>Synthetic samples only.</b> Sizes on real data are not yet known.</li>
<li><b>A demonstration signing key.</b> The signed examples show the mechanisms; the key behind them is published with the site's source and proves nothing about an issuer.</li>
<li><b>Scanning.</b> Not yet tested systematically on physical phones. The <a href="scan-test/">scan test</a> checks your own phone; its results stay on that phone.</li>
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
