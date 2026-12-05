/**
 * codecs-page.ts — builds the platform Codec Directory (/codecs/) and per-codec hub pages
 * (/codecs/fhir-generic/, /codecs/cycle-log/, and the SHA-256 extension codecs). Designed to
 * scale cleanly to 10–100 independent domain codecs without hardcoding domain-specific tools
 * into the global site navigation.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as zlib from "node:zlib";
import { esc, num, page } from "./layout.ts";
import { REPO } from "./nav.ts";
import { PAGE_NAMES, qrVersionText, TERMS } from "./shared/terms.ts";
import { bytesToDigits, toLinkText, toViewerQr } from "../src/transport.ts";
import { pack } from "../src/card.ts";
import { runCodec } from "../src/host.ts";
import { versionFor } from "./shared/qrfit.ts";
import { encodeGenericCard, loadFhirDict } from "../codecs/fhir-generic/encode.ts";
import type { FhirGenericInput } from "../codecs/fhir-generic/model.d.ts";
import { slugify } from "./docs.ts";
import { resultsSection, type PersonaRow } from "./home.ts";
import type { Doc } from "./docs.ts";
import type { MeasuredExtensionCodec } from "./extensions.ts";

export interface PublishedCodecEntry {
  id: number;
  name: string;
  sha256: string;
  bytes: number;
  summary: string;
  module: string;
  moduleBySha256: string;
  documents: string;
  canonical: boolean;
}

export interface FhirGenericSampleRow {
  name: string;
  title: string;
  fhirVersion: string;
  origJsonBytes: number;
  preparedJsonBytes: number;
  zstdDefaultPayloadBytes: number;
  zstdDefaultCardBytes: number;
  zstdPreservePayloadBytes: number;
  zstdPreserveCardBytes: number;
  deflateOrigBytes: number;
  deflateQrL: number | null;
  qrL: number | null;
  qrM: number | null;
  digits: string;
  entries: number;
  hasBundle: boolean;
  hasShlink: boolean;
  rewrittenRefs: number;
  strippedIds: number;
  origText: string;
  decodedText: string;
}

const FHIR_GENERIC_SPECS: { name: string; title: string; fhirVersion: string }[] = [
  { name: "immunization-4doses", title: "4-dose immunization record (HTTPS fullUrls)", fhirVersion: "FHIR R4" },
  { name: "lab-bmp-cbc", title: "Basic metabolic & CBC lab panel (urn:uuid refs)", fhirVersion: "FHIR R4" },
  { name: "r5-medication-summary", title: "FHIR R5 MedicationRequest & Condition summary", fhirVersion: "FHIR R5" },
  { name: "ips-with-urls", title: "IPS document with external URLs & contained author", fhirVersion: "FHIR R4" },
  { name: "shlink-only", title: "1A SHLink-only card (zero inline PHI)", fhirVersion: "1A SHLink" },
];

const utf8Enc = new TextEncoder();

function safeQrVersion(card: Uint8Array, ecLevel: "L" | "M"): number | null {
  try {
    return toViewerQr(card, { ecLevel, maxVersion: 40 }).version;
  } catch {
    return null;
  }
}

/** Measure all 5 showcase examples for Codec #1 (fhir-generic) in both default and preserveIds modes. */
export async function measureFhirGenericSamples(codecId = 1): Promise<{
  samples: FhirGenericSampleRow[];
  brotliBytes: number;
  dictBytes: number;
}> {
  const repo = join(import.meta.dir, "..");
  const wasmBytes = new Uint8Array(readFileSync(join(repo, "codecs/fhir-generic/fhir-generic.wasm")));
  const dict = loadFhirDict();
  const brotliBytes = zlib.brotliCompressSync(wasmBytes, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;

  const samples: FhirGenericSampleRow[] = [];
  for (const spec of FHIR_GENERIC_SPECS) {
    const rawText = readFileSync(join(repo, `codecs/fhir-generic/examples/${spec.name}.json`), "utf8");
    const input = JSON.parse(rawText) as FhirGenericInput;
    const minifiedOrig = JSON.stringify(input);
    const origJsonBytes = utf8Enc.encode(minifiedOrig).length;

    const encDefault = encodeGenericCard(input, { dictionary: dict, preserveIds: false });
    const encPreserve = encodeGenericCard(input, { dictionary: dict, preserveIds: true });

    const cardDefault = pack({ codec: { id: codecId }, input: encDefault.payload });
    const cardPreserve = pack({ codec: { id: codecId }, input: encPreserve.payload });

    const decoded = await runCodec(wasmBytes, encDefault.payload);
    const deflateOrigBytes = Bun.deflateSync(utf8Enc.encode(minifiedOrig), { level: 9 }).length;

    const hasBundle = Boolean(decoded.bundle);
    const hasShlink = Boolean(decoded.shlink);
    const entries = hasBundle && Array.isArray(decoded.bundle?.entry) ? decoded.bundle.entry.length : 0;

    samples.push({
      name: spec.name,
      title: spec.title,
      fhirVersion: spec.fhirVersion,
      origJsonBytes,
      preparedJsonBytes: encDefault.bundleJsonBytes || origJsonBytes,
      zstdDefaultPayloadBytes: encDefault.payload.length,
      zstdDefaultCardBytes: cardDefault.length,
      zstdPreservePayloadBytes: encPreserve.payload.length,
      zstdPreserveCardBytes: cardPreserve.length,
      deflateOrigBytes,
      deflateQrL: versionFor(deflateOrigBytes, "viewer"),
      qrL: safeQrVersion(cardDefault, "L"),
      qrM: safeQrVersion(cardDefault, "M"),
      digits: bytesToDigits(cardDefault),
      entries,
      hasBundle,
      hasShlink,
      rewrittenRefs: encDefault.prepareStats.rewrittenRefs,
      strippedIds: encDefault.prepareStats.strippedIds,
      origText: rawText,
      decodedText: decoded.text,
    });
  }

  return { samples, brotliBytes, dictBytes: dict.length };
}

const decodeEntities = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/**
 * Render a codec's README.md for embedding inside its hub page (/codecs/<name>/).
 * Reuses Bun.markdown.html (same engine as site/docs.ts), strips the leading h1, shifts remaining
 * headings down by one level (h2 -> h3, etc.) to fit under the hub page's section h2, rewrites
 * relative links so zero broken links remain, and wraps tables in accessible scrolling containers.
 */
export function renderCodecReadme(
  md: string,
  opts: { name: string; localFiles?: string[]; wasmHref?: string },
): string {
  const { name, localFiles = [], wasmHref } = opts;
  const localSet = new Set(localFiles);
  let html: string = Bun.markdown.html(md);

  // Strip the document's leading h1 (the hub page already renders the page h1).
  html = html.replace(/<h1(?:\s[^>]*)?>[\s\S]*?<\/h1>\s*/, "");

  // Shift h2..h5 down by one level (h6 stays h6) and assign unique spec-prefixed heading ids.
  const seenIds = new Map<string, number>();
  html = html.replace(/<h([2-6])>([\s\S]*?)<\/h\1>/g, (_m, lvlStr: string, inner: string) => {
    const lvl = Math.min(6, Number(lvlStr) + 1);
    const base = `spec-${slugify(decodeEntities(inner)) || "section"}`;
    const n = seenIds.get(base) ?? 0;
    seenIds.set(base, n + 1);
    const id = n ? `${base}-${n}` : base;
    return `<h${lvl} id="${id}">${inner}</h${lvl}>`;
  });

  // Set code blocks aside before rewriting links.
  const blocks: string[] = [];
  html = html.replace(/<pre>[\s\S]*?<\/pre>/g, (m) => `\u0000${blocks.push(m) - 1}\u0000`);

  // Rewrite relative links so every link resolves cleanly on the static site or on GitHub.
  html = html.replace(/<a href="([^"]+)"/g, (m, href: string) => {
    if (/^[a-z]+:|^#|^\//i.test(href)) return m;
    const [rawPath, frag] = href.split("#") as [string, string | undefined];
    const clean = rawPath.replace(/^\.\//, "");
    const suffix = frag ? `#${frag}` : "";
    if (!clean) return m;
    if (clean === "model.d.ts") return `<a href="model.d.ts.txt${suffix}"`;
    if (clean === `${name}.wasm`) return `<a href="${esc(wasmHref ?? `${name}.wasm`)}${suffix}"`;
    if (localSet.has(clean)) return `<a href="${esc(clean)}${suffix}"`;
    if (clean === "CODEC-ABI.md" || clean.endsWith("/CODEC-ABI.md")) {
      return `<a href="../../reference/codec-abi/${suffix}"`;
    }
    return `<a href="${REPO}/blob/main/codecs/${esc(name)}/${clean}${suffix}"`;
  });

  // Restore code blocks and make them keyboard-scrollable.
  html = html.replace(/\u0000(\d+)\u0000/g, (_m, n) => blocks[Number(n)]!);
  html = html.replace(/<pre>/g, `<pre tabindex="0">`);

  // Wrap tables in scrolling regions with unique aria-labels derived from the nearest heading.
  let heading = `${name} specification`;
  const seenTables = new Map<string, number>();
  html = html
    .replace(/<h[2-6] id="[^"]*">([\s\S]*?)<\/h[2-6]>|<table>/g, (m, inner: string | undefined) => {
      if (inner !== undefined) {
        heading = decodeEntities(inner).trim();
        return m;
      }
      const n = (seenTables.get(heading) ?? 0) + 1;
      seenTables.set(heading, n);
      return `<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`Table: ${heading}${n > 1 ? ` (${n})` : ""}`)}">\n<table>`;
    })
    .replace(/<\/table>/g, "</table>\n</div>");

  return html;
}

/**
 * Render an extension codec's README.md for embedding inside its hub page (/codecs/<name>/).
 */
export function renderExtensionReadme(md: string, ext: MeasuredExtensionCodec): string {
  return renderCodecReadme(md, { name: ext.name });
}

/** Compact, mobile-friendly WASM module size label (e.g. "6.65 MiB", "51.2 KB", "8,400 B"). */
export function formatWasmSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 10_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${num.format(bytes)} B`;
}

function qrRangeText(samples: { qrL: number | null }[]): string {
  const qs = samples.map((s) => s.qrL).filter((v): v is number => v != null);
  if (!qs.length) return "—";
  const lo = Math.min(...qs);
  const hi = Math.max(...qs);
  return lo === hi ? qrVersionText(lo, "L") : `Version ${lo}–${hi} (L)`;
}

/** The platform Codec Directory & Registry (/codecs/). */
export function codecsDirectoryPage(opts: {
  note: string;
  published: PublishedCodecEntry[];
  extensions?: MeasuredExtensionCodec[];
}): string {
  const { note, published, extensions = [] } = opts;
  const cards = published.map((c) => {
    const idHex = `0x${c.id.toString(16).padStart(2, "0")}`;
    const extraBtn = c.name === "fhir-generic" ? ` <a class="button small" href="../compose/">Card Composer</a>` : "";
    return `<article class="card-tile" id="codec-${c.id}">
<h3><a href="${esc(c.name)}/">${esc(c.name)}</a> <span class="tag">Codec #${c.id} · <code>${idHex}</code></span></h3>
<p>${esc(c.summary)}</p>
<div class="tile-meta">
<span title="${num.format(c.bytes)} B"><b>WASM:</b> ${formatWasmSize(c.bytes)}</span>
<span><b>Canonical:</b> ${c.canonical ? "Yes" : "No"}</span>
<span><b>SHA-256:</b> <code>${c.sha256.slice(0, 12)}…</code></span>
</div>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="${esc(c.name)}/">Open codec hub</a>${extraBtn} <a class="button small" href="../${c.module}" download>WASM</a></p>
</article>`;
  }).join("\n");

  const tableRows = published.map((c) => `<tr>
<th scope="row"><a href="${esc(c.name)}/"><code>${esc(c.name)}</code></a></th>
<td class="n" data-label="Registry ID">${c.id} (<code>0x${c.id.toString(16).padStart(2, "0")}</code>)</td>
<td data-label="Canonical">${c.canonical ? "Yes" : "No"}</td>
<td class="n" data-label="Module size" title="${num.format(c.bytes)} B">${formatWasmSize(c.bytes)}</td>
<td data-label="SHA-256"><a href="../${c.moduleBySha256}"><code>${c.sha256.slice(0, 16)}…</code></a></td>
<td data-label="Module"><a href="../${c.module}">by id</a> · <a href="../${c.moduleBySha256}">by hash</a></td>
</tr>`).join("\n");

  const extensionSection = extensions.length
    ? (() => {
        const extCards = extensions.map((ext) => {
          const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
          const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
          const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
          const maxRatio = Math.max(...ext.samples.map((s) => Math.round(s.bundleBytes / s.cardBytes)));
          return `<article class="card-tile" id="ext-${esc(ext.name)}">
<h3><a href="${esc(ext.name)}/">${esc(ext.title)}</a> <span class="tag">SHA-256 · <code>0x00</code></span></h3>
<p class="note"><code>${esc(ext.name)}</code> · ${esc(ext.paradigm)}</p>
<p>${esc(ext.summary)}</p>
<div class="tile-meta">
<span title="${num.format(ext.wasmBytes)} B"><b>WASM:</b> ${formatWasmSize(ext.wasmBytes)}</span>
<span><b>Card:</b> ${num.format(minCard)}–${num.format(maxCard)} B</span>
<span><b>Max FHIR ÷ card:</b> ${num.format(maxRatio)}×</span>
<span><b>SHA-256:</b> <code>${ext.sha256.slice(0, 12)}…</code></span>
</div>
<p class="actions" style="margin:var(--space-2) 0 0"><a class="button small primary" href="../view/#shc2:/${featured.digits}">Live viewer demo</a> <a class="button small" href="${esc(ext.name)}/">Codec hub</a> <a class="button small" href="../${ext.moduleBySha256}" download>WASM</a></p>
</article>`;
        }).join("\n");

        const extRows = extensions.map((ext) => {
          const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
          const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
          const maxRatio = Math.max(...ext.samples.map((s) => Math.round(s.bundleBytes / s.cardBytes)));
          return `<tr>
<th scope="row"><a href="${esc(ext.name)}/"><code>${esc(ext.name)}</code></a><span class="note" style="display:block;font-weight:400">${esc(ext.title)}</span></th>
<td data-label="Paradigm">${esc(ext.paradigm)}</td>
<td class="n" data-label="WASM size" title="${num.format(ext.wasmBytes)} B">${formatWasmSize(ext.wasmBytes)}</td>
<td class="n" data-label="Samples">${ext.samples.length}</td>
<td class="n" data-label="Card bytes">${num.format(minCard)}–${num.format(maxCard)} B</td>
<td class="n" data-label="QR L range">${esc(qrRangeText(ext.samples))}</td>
<td class="n" data-label="Max FHIR ÷ card">${num.format(maxRatio)}×</td>
<td data-label="SHA-256"><a href="../${ext.moduleBySha256}" download><code>${ext.sha256.slice(0, 16)}…</code></a></td>
</tr>`;
        }).join("\n");

        return `<section id="extensions">
<h2>SHA-256 Extension Codecs (${extensions.length})</h2>
<div class="prose">
<p>Any clinical domain can ship a portable codec without central registry approval by using content-addressed framing: a leading <code>0x00</code> byte followed by the 32-byte <code>sha256(wasm)</code> digest. When a card opens, any viewer can fetch the module by hash and cryptographically verify its exact bytes before running it inside the zero-import WebAssembly sandbox.</p>
</div>
<div class="card-grid">${extCards}</div>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="SHA-256 extension codecs comparison table">
<table>
<thead><tr><th>Codec</th><th>Paradigm</th><th class="n">WASM size</th><th class="n">Samples</th><th class="n">Card bytes</th><th class="n">QR L range</th><th class="n">Max FHIR ÷ card</th><th>SHA-256</th></tr></thead>
<tbody>${extRows}</tbody>
</table>
</div>
</section>`;
      })()
    : "";

  const body = `<div class="pagehead">
<p class="eyebrow">SMART Health Cards Lab · Codec Registry</p>
<h1>${PAGE_NAMES.codecs}</h1>
<p class="lede">Portable, zero-import WebAssembly codecs that expand dense QR card payloads into standard FHIR Bundles (universal R4–R6 baseline plus domain-specific R4 codecs). Each codec owns its own input model, wire format, sample records, and interactive tools.</p>
<p class="prose">${esc(note)} The machine-readable registry is published at <a href="../registry.json"><code>registry.json</code></a>. Unregistered codecs can also be named directly in a card with a <code>0x00</code> prefix followed by the 32-byte SHA-256 of the WebAssembly module.</p>
</div>

<section id="directory">
<h2>Registered codecs (${published.length})</h2>
<div class="card-grid">${cards}</div>
<div class="tablewrap stacks" tabindex="0" role="region" aria-label="Registered codecs table">
<table>
<thead><tr><th>Codec</th><th class="n">Registry ID</th><th>Canonical</th><th class="n">Module size</th><th>SHA-256</th><th>Module</th></tr></thead>
<tbody>${tableRows}</tbody>
</table>
</div>
</section>

${extensionSection}

<section id="viewer-dispatch">
<h2>How codecs plug into viewers</h2>
<div class="prose">
<p>Every QR card starts with its codec reference (a registry ID byte or a 32-byte SHA-256 hash), followed by the codec's binary payload and a 2-byte check. The <a href="../view/">universal viewer</a> unpacks the reference, runs the matching WebAssembly module in a sandbox with zero imports, and receives a standard FHIR Bundle (or a <code>CODEC-ABI v0.2</code> <code>1A</code> envelope with an embedded SMART Health Link).</p>
<p>Because the right clinical visualization differs completely across domains — a menstrual-cycle calendar looks nothing like an ECG waveform, CGM glucose profile, dental chart, or pharmacogenomics alert panel — each codec can register its own specialized viewer plugin. Any codec without a custom UI (including universal <code>fhir-generic</code> Bundles across R4, R4B, R5, and R6) opens cleanly in the universal viewer's generic FHIR Bundle view.</p>
</div>
</section>

<section id="authoring">
<h2>Adding a new codec</h2>
<div class="prose">
<p>The platform is built for dozens of independent domain codecs. To add one, implement the <a href="../reference/codec-abi/">Codec interface (ABI)</a> (<code>shc_decode</code>, optional <code>shc_encode</code>, zero WASI/host imports, deterministic output, bounded memory), publish its schemas and profiles under <code>codecs/&lt;name&gt;/</code>, and either reference it directly via <code>0x00 || sha256(wasm)</code> or register its module in <a href="../registry.json"><code>registry.json</code></a>.</p>
<p class="actions"><a class="button" href="../reference/codec-abi/">Read the Codec ABI</a> <a class="button" href="../developers/">Developer guide</a></p>
</div>
</section>`;

  return page({
    title: `${PAGE_NAMES.codecs}: SMART Health Cards Lab`,
    description: "Directory and registry of portable WebAssembly codecs (registered and SHA-256 content-addressed extensions) for SMART Health Cards Lab QR codes.",
    current: "codecs",
    root: "../",
    body,
    mainClass: "docpage",
  });
}

/** Per-codec hub page for a SHA-256 content-addressed extension codec (/codecs/<name>/). */
export function extensionCodecHubPage(opts: {
  ext: MeasuredExtensionCodec;
  readmeHtml: string;
}): string {
  const { ext, readmeHtml } = opts;
  const featured = ext.samples.find((s) => s.name === ext.featuredSample) ?? ext.samples[0]!;
  const minCard = Math.min(...ext.samples.map((s) => s.cardBytes));
  const maxCard = Math.max(...ext.samples.map((s) => s.cardBytes));
  const maxRatio = Math.max(...ext.samples.map((s) => Math.round(s.bundleBytes / s.cardBytes)));
  const qrLs = ext.samples.map((s) => s.qrL).filter((v): v is number => v != null);
  const bestQrL = qrLs.length ? Math.min(...qrLs) : null;
  const worstQrL = qrLs.length ? Math.max(...qrLs) : null;

  const sampleRows = ext.samples.map((s) => {
    const ratio = Math.round(s.bundleBytes / s.cardBytes);
    const qrCell = `${s.qrL ? qrVersionText(s.qrL, "L") : "—"} / ${s.qrM ? qrVersionText(s.qrM, "M") : "—"}`;
    const deflateQrCell = s.deflateQr ? qrVersionText(s.deflateQr, "L") : "fits none";
    const entriesLabel = s.entries === 0 ? "SHLink only" : `${num.format(s.entries)} ${s.entries === 1 ? "entry" : "entries"}`;
    return `<tr>
<th scope="row"><a href="../../view/#shc2:/${s.digits}">${esc(s.name)}</a><span class="note" style="display:block;font-weight:400">${esc(s.title)}</span></th>
<td class="n">${num.format(s.cardBytes)} B<span class="note" style="display:block">${esc(qrCell)}</span></td>
<td class="n">${num.format(s.bundleBytes)} B<span class="note" style="display:block">${entriesLabel}</span></td>
<td class="n">${num.format(s.deflateBytes)} B<span class="note" style="display:block">${esc(deflateQrCell)}</span></td>
<td class="n"><b>${num.format(ratio)}×</b></td>
<td><a href="examples/${esc(s.name)}.model.json">model.json</a> · <a href="examples/${esc(s.name)}.card.txt">card.txt</a> · <a href="examples/${esc(s.name)}.fhir.json">fhir.json</a></td>
</tr>`;
  }).join("\n");

  const quickLaunch = ext.samples
    .map((s) => `<a class="button small${s.name === featured.name ? " primary" : ""}" href="../../view/#shc2:/${s.digits}">${esc(s.name)}</a>`)
    .join(" ");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">${esc(ext.name)}</li></ol></nav>

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">SHA-256 Extension · <code>0x00</code></span>
<span class="tag">${ext.imports} WASM imports · 0 floats</span>
<span class="tag">${esc(ext.paradigm)}</span>
</div>
<h1>${esc(ext.title)}</h1>
<p class="lede">${esc(ext.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM module</span><span class="v" title="${num.format(ext.wasmBytes)} bytes">${formatWasmSize(ext.wasmBytes)}</span><span class="d"><a href="${esc(ext.name)}.wasm" download>${esc(ext.name)}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Card sizes</span><span class="v">${num.format(minCard)}–${num.format(maxCard)} B</span><span class="d">across ${ext.samples.length} ${TERMS.samples}</span></div>
<div class="kpi-tile"><span class="k">Max FHIR ÷ card</span><span class="v">${num.format(maxRatio)}×</span><span class="d">deterministic FHIR R4 output</span></div>
<div class="kpi-tile"><span class="k">Best QR version</span><span class="v">${bestQrL != null ? esc(qrVersionText(bestQrL, "L")) : "—"}</span><span class="d">${worstQrL != null && worstQrL !== bestQrL ? `up to ${esc(qrVersionText(worstQrL, "L"))}` : "error correction level L"}</span></div>
</div>
<p class="actions">
<a class="button primary" href="../../view/#shc2:/${featured.digits}">Try live in Viewer (${esc(featured.name)})</a>
<a class="button" href="../../${ext.moduleBySha256}" download>Download WASM (by hash)</a>
<a class="button" href="model.d.ts.txt">View model.d.ts</a>
</p>
<p class="note">Quick launch any ${TERMS.sample} in the universal viewer:</p>
<p class="actions" style="margin-top:var(--space-2)">${quickLaunch}</p>
<dl class="facts">
<div><dt>Card header</dt><dd><code>0x00</code> followed by the 32-byte SHA-256 digest of the WebAssembly module (35 bytes total card framing including the 2-byte SHA-256 check)</dd></div>
<div><dt>SHA-256</dt><dd><code>${ext.sha256}</code> (<a href="../../${ext.moduleBySha256}" download>download by hash</a>)</dd></div>
<div><dt>WASM size</dt><dd>${formatWasmSize(ext.wasmBytes)} (${num.format(ext.wasmBytes)} bytes)</dd></div>
<div><dt>WASM exports</dt><dd>${ext.exports.map((e) => `<code>${esc(e)}</code>`).join(", ")} (${ext.imports} host imports)</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="${esc(ext.name)}.wasm" download><code>codecs/${esc(ext.name)}/${esc(ext.name)}.wasm</code></a> · <a href="${REPO}/tree/main/codecs/${esc(ext.name)}">Source on GitHub</a></dd></div>
</dl>
</div>

<section id="samples">
<h2>Sample records &amp; benchmarks (${ext.samples.length})</h2>
<p class="prose">Each ${TERMS.sample} below was encoded at build time by <code>${esc(ext.name)}.wasm</code>, wrapped in a SHA-256 content-addressed card (<code>0x00 || sha256</code>), and decoded back into a FHIR R4 Bundle (or a CODEC-ABI v0.2 <code>1A</code> envelope with an optional embedded SHLink). Click any record name to open its live QR card in the universal viewer.</p>
<div class="tablewrap" tabindex="0" role="region" aria-label="${esc(`${ext.name} sample records and benchmarks`)}">
<table class="samplefiles">
<thead><tr><th>Record</th><th class="n">Card &amp; QR (L / M)</th><th class="n">FHIR JSON</th><th class="n">DEFLATE (L9)</th><th class="n">FHIR ÷ card</th><th>Downloads</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
</section>

<section id="spec">
<h2>Technical specification &amp; format</h2>
<p class="meta">Rendered from <a href="${REPO}/blob/main/${ext.readmePath}"><code>${esc(ext.readmePath)}</code></a> in the repository.</p>
<article class="doc-body" data-source="markdown">
${readmeHtml}
</article>
</section>`;

  return page({
    title: `${ext.name} (${ext.title}): SMART Health Cards Lab`,
    description: ext.summary,
    current: "codecs",
    root: "../../",
    body,
    mainClass: "docpage",
  });
}

/** The fhir-generic universal codec hub (/codecs/fhir-generic/). */
export function fhirGenericHubPage(opts: {
  codec: PublishedCodecEntry;
  samples: FhirGenericSampleRow[];
  readmeHtml: string;
  brotliBytes?: number;
  dictBytes?: number;
}): string {
  const { codec, samples, readmeHtml, brotliBytes = 46_670, dictBytes = 114_688 } = opts;
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const featured = samples.find((s) => s.name === "immunization-4doses") ?? samples[0]!;
  const wasmKiB = (codec.bytes / 1024).toFixed(1);
  const brotliKiB = (brotliBytes / 1024).toFixed(1);
  const dictKiB = Math.round(dictBytes / 1024);

  const sampleRows = samples.map((s) => {
    const savedBytes = s.zstdPreservePayloadBytes - s.zstdDefaultPayloadBytes;
    const savedPct = s.zstdPreservePayloadBytes > 0 ? ((savedBytes / s.zstdPreservePayloadBytes) * 100).toFixed(1) : "0.0";
    const savingsCell = s.hasBundle && savedBytes > 0
      ? `<b>-${num.format(savedBytes)} B</b><span class="note" style="display:block">-${savedPct}% (${num.format(s.rewrittenRefs)} refs, ${num.format(s.strippedIds)} ids)</span>`
      : `—<span class="note" style="display:block">${s.hasBundle ? "no internal refs" : "SHLink only"}</span>`;
    const qrCell = s.qrL ? qrVersionText(s.qrL, "L") : "—";
    const qrMNote = s.qrM ? qrVersionText(s.qrM, "M") : "—";
    const deflateQrNote = s.deflateQrL ? qrVersionText(s.deflateQrL, "L") : "fits none";
    const entriesLabel = !s.hasBundle
      ? "1A SHLink only"
      : `${num.format(s.entries)} ${s.entries === 1 ? "entry" : "entries"} · ${esc(s.fhirVersion)}`;
    return `<tr>
<th scope="row"><a href="../../view/#shc2:/${s.digits}">${esc(s.name)}</a><span class="note" style="display:block;font-weight:400">${esc(s.title)}</span></th>
<td class="n">${num.format(s.origJsonBytes)} B<span class="note" style="display:block">${entriesLabel}</span></td>
<td class="n"><b>${num.format(s.zstdDefaultCardBytes)} B</b><span class="note" style="display:block">${num.format(s.zstdDefaultPayloadBytes)} B payload</span></td>
<td class="n">${num.format(s.zstdPreserveCardBytes)} B<span class="note" style="display:block">${num.format(s.zstdPreservePayloadBytes)} B payload</span></td>
<td class="n">${savingsCell}</td>
<td class="n">${num.format(s.deflateOrigBytes)} B<span class="note" style="display:block">${esc(deflateQrNote)}</span></td>
<td class="n"><b>${esc(qrCell)}</b><span class="note" style="display:block">${esc(qrMNote)}</span></td>
<td><a href="examples/${esc(s.name)}.json">json</a> · <a href="examples/${esc(s.name)}.card.txt">card.txt</a> · <a href="examples/${esc(s.name)}.fhir.json">fhir.json</a></td>
</tr>`;
  }).join("\n");

  const quickLaunch = samples
    .map((s) => `<a class="button small${s.name === featured.name ? " primary" : ""}" href="../../view/#shc2:/${s.digits}">${esc(s.name)}</a>`)
    .join(" ");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">fhir-generic</li></ol></nav>

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Codec #${codec.id} · <code>${idHex}</code></span>
<span class="tag">Multi-FHIR-version (R4/R4B/R5/R6)</span>
<span class="tag">${codec.canonical ? "Canonical encoding" : "Non-canonical"}</span>
<span class="tag">Zstd + ${dictKiB} KiB FHIR dict</span>
<span class="tag">Native 1A SHLink</span>
</div>
<h1>fhir-generic codec</h1>
<p class="lede">${esc(codec.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM size</span><span class="v" title="${num.format(codec.bytes)} bytes">${wasmKiB} KiB</span><span class="d">${brotliKiB} KiB brotli · <a href="../../${codec.module}" download>codecs/${codec.id}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Dictionary</span><span class="v">${dictKiB} KiB</span><span class="d"><a href="fhir112k.dict" download>fhir112k.dict</a></span></div>
<div class="kpi-tile"><span class="k">Supported FHIR versions</span><span class="v">Any (R4–R6)</span><span class="d">version-agnostic JSON Bundle</span></div>
<div class="kpi-tile"><span class="k">Samples</span><span class="v">${samples.length}</span><span class="d">R4, R5 &amp; 1A SHLink benchmarks</span></div>
</div>
<p class="actions">
<a class="button primary" href="../../compose/">Try in Card Composer</a>
<a class="button" href="../../view/#shc2:/${featured.digits}">Open sample in Viewer</a>
<a class="button" href="../../${codec.module}" download>Download WASM</a>
<a class="button" href="model.d.ts.txt">View model.d.ts</a>
</p>
<p class="note">Quick launch any showcase ${TERMS.sample} in the universal viewer:</p>
<p class="actions" style="margin-top:var(--space-2)">${quickLaunch}</p>
<dl class="facts">
<div><dt>Registry ID</dt><dd>${codec.id}, written in a card as the single byte <code>${codec.id.toString(16).padStart(2, "0")}</code></dd></div>
<div><dt>SHA-256</dt><dd><code>${codec.sha256}</code> (<a href="../../${codec.moduleBySha256}" download>download by hash</a>)</dd></div>
<div><dt>WASM exports</dt><dd><code>memory</code>, <code>shc_alloc</code>, <code>shc_decode</code>, <code>shc_info</code> (0 host imports, 0 floats, <code>#&#33;[forbid(unsafe_code)]</code> core)</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="fhir112k.dict" download><code>fhir112k.dict</code></a> · <a href="../../${codec.module}" download><code>codecs/${codec.id}.wasm</code></a> · <a href="${REPO}/tree/main/codecs/fhir-generic">Source on GitHub</a></dd></div>
</dl>
</div>

<section id="benchmarks">
<h2>Showcase benchmarks &amp; sample records (${samples.length})</h2>
<p class="prose">Each ${TERMS.sample} below was encoded at build time with <code>encodeGenericCard()</code> (Zstd level 19 with the ${dictKiB} KiB multi-version FHIR dictionary) in both modes — default deep <code>resource:#</code> reference rewriting (<code>preserveIds: false</code>) and verbatim ID preservation (<code>preserveIds: true</code>) — verified through <code>codecs/${codec.id}.wasm</code>, and compared against raw DEFLATE (level 9) of the original minified JSON. Card byte totals include the 1-byte registry reference (<code>${idHex}</code>) and 2-byte SHA-256 check. Click any record to open its live QR card in the universal viewer, or paste your own FHIR Bundle in the <a href="../../compose/">Card Composer</a>.</p>
<div class="tablewrap" tabindex="0" role="region" aria-label="fhir-generic showcase benchmarks">
<table class="samplefiles">
<thead><tr><th>Record</th><th class="n">Original JSON</th><th class="n">Zstd (<code>resource:#</code> default)</th><th class="n">Zstd (<code>preserveIds: true</code>)</th><th class="n">Savings</th><th class="n">Raw DEFLATE</th><th class="n">QR Version-L</th><th>Files</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
</section>

<section id="spec">
<h2>Technical specification &amp; wire format</h2>
<p class="meta">Rendered from <a href="${REPO}/blob/main/codecs/fhir-generic/README.md"><code>codecs/fhir-generic/README.md</code></a> in the repository.</p>
<article class="doc-body" data-source="markdown">
${readmeHtml}
</article>
</section>`;

  return page({
    title: "fhir-generic codec: SMART Health Cards Lab",
    description: `Hub for Codec #${codec.id} (fhir-generic): universal multi-FHIR-version (R4/R4B/R5/R6) Zstd + 112 KiB dictionary baseline codec with deep resource:# reference rewriting and native 1A SHLink support.`,
    current: "codecs",
    root: "../../",
    body,
    mainClass: "docpage",
  });
}

/** The cycle-log codec hub (/codecs/cycle-log/). */
export function cycleLogHubPage(opts: {
  codec: PublishedCodecEntry;
  docs: Doc[];
  rows: PersonaRow[];
  profileCount: number;
  valueSetCount: number;
  codeSystem: { version: string; status: string; description: string; concept: { code: string; display: string; definition?: string }[] };
}): string {
  const { codec, docs, rows, profileCount, valueSetCount, codeSystem } = opts;
  const idHex = `0x${codec.id.toString(16).padStart(2, "0")}`;
  const minCard = Math.min(...rows.map((r) => r.cardBytes));
  const maxCard = Math.max(...rows.map((r) => r.cardBytes));

  const tools = [
    {
      title: "Open in Viewer",
      href: "../../view/#sample=copper-iud",
      desc: "Inspect synthetic cycle-log cards with the specialized clinical view: KPI snapshot, calendar, cycles, BBT, symptoms, medications, and scannable QR.",
      meta: `Codec #${codec.id} viewer plugin`,
    },
    {
      title: PAGE_NAMES.import,
      href: "import/",
      desc: "Turn period days in a calendar export (.ics) into a cycle-log record, card, and QR code locally in your browser.",
      meta: "Client-side .ics importer",
    },
    {
      title: PAGE_NAMES.lab,
      href: "lab/",
      desc: "Trim span, toggle categories, and watch the real WASM encoder's card size, QR version, and byte breakdown react live.",
      meta: "Interactive budget explorer",
    },
    {
      title: PAGE_NAMES.explain,
      href: "explain/",
      desc: "Take a real cycle-log card apart symbol by symbol, from QR digits and card bytes down to each day's range-coder cost.",
      meta: "Bit-level explainer",
    },
    {
      title: PAGE_NAMES.fit,
      href: "fit/",
      desc: "Lift an arbitrary FHIR R4 Bundle into CycleLog with a per-resource report, and apply omission-only reduction steps to fit a chosen QR version.",
      meta: "Lifter & planner (experimental)",
    },
  ];

  const toolCards = tools.map((t) => `<article class="card-tile">
<h3><a href="${t.href}">${esc(t.title)}</a></h3>
<p>${esc(t.desc)}</p>
<div class="tile-meta"><span>${esc(t.meta)}</span></div>
</article>`).join("\n");

  const relDoc = (outPath: string) => outPath.replace(/^codecs\/cycle-log\//, "");
  const docItems = [
    { href: "input-model/", label: TERMS.inputModel, line: "The JSON model an app writes: uniform dated entry arrays, FHIR Coding, inventory diagram, normative TypeScript types, JSON Schema, and built-in vocabulary tables." },
    { href: "profiles/", label: PAGE_NAMES.profiles, line: `The cycle-log codec's ${profileCount} closed FHIR R4 profiles and ${valueSetCount} value sets, generated directly from the model.` },
    ...docs.filter((d) => d.group === "codec").map((d) => ({ href: relDoc(d.out), label: d.label, line: d.line })),
  ].map((d) => `<div><dt><a href="${d.href}">${esc(d.label)}</a></dt><dd>${esc(d.line)}</dd></div>`).join("\n");

  const sampleRows = rows.map((r) => `<tr>
<th scope="row"><a href="../../view/#sample=${r.name}">${esc(r.name)}</a></th>
<td><a href="examples/${r.name}.model.json">${esc(r.name)}.model.json</a> <span class="note">${num.format(r.modelBytes)} B</span></td>
<td><a href="examples/${r.name}.card.txt">digits</a> · <a href="../../${toLinkText(r.firstBytes, "#").replace(/^#/, "#")}">link</a> <span class="note">${num.format(r.cardBytes)} B</span></td>
<td><a href="examples/${r.name}.fhir.json">${esc(r.name)}.fhir.json</a> <span class="note">${num.format(r.bundleBytes)} B</span></td>
</tr>`).join("\n");

  const concepts = codeSystem.concept.map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${esc(c.display)}</td><td>${esc(c.definition ?? "")}</td></tr>`).join("\n");

  const body = `<nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="../">${PAGE_NAMES.codecs}</a></li><li aria-current="page">cycle-log</li></ol></nav>

<div class="pagehead">
<div class="codec-head-tags">
<span class="tag">Codec #${codec.id} · <code>${idHex}</code></span>
<span class="tag">${codec.canonical ? "Canonical encoding" : "Non-canonical"}</span>
<span class="tag">0 WASM imports · 0 floats</span>
</div>
<h1>cycle-log codec</h1>
<p class="lede">${esc(codec.summary)}</p>
<div class="kpi-strip">
<div class="kpi-tile"><span class="k">WASM module</span><span class="v" title="${num.format(codec.bytes)} bytes">${formatWasmSize(codec.bytes)}</span><span class="d"><a href="../../${codec.module}">codecs/${codec.id}.wasm</a></span></div>
<div class="kpi-tile"><span class="k">Card sizes</span><span class="v">${num.format(minCard)}–${num.format(maxCard)} B</span><span class="d">across ${rows.length} ${TERMS.samples}</span></div>
<div class="kpi-tile"><span class="k">FHIR profiles</span><span class="v">${profileCount}</span><span class="d">${valueSetCount} value sets</span></div>
<div class="kpi-tile"><span class="k">Proposed codes</span><span class="v">${codeSystem.concept.length}</span><span class="d"><a href="#codesystem">CodeSystem/cycle-log</a></span></div>
</div>
<dl class="facts">
<div><dt>Registry ID</dt><dd>${codec.id}, written in a card as the single byte <code>${codec.id.toString(16).padStart(2, "0")}</code></dd></div>
<div><dt>SHA-256</dt><dd><code>${codec.sha256}</code> (<a href="../../${codec.moduleBySha256}">download by hash</a>)</dd></div>
<div><dt>Machine-readable files</dt><dd><a href="model.d.ts.txt"><code>model.d.ts</code></a> · <a href="model.schema.json"><code>model.schema.json</code></a> · <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a> · <a href="examples/minimal-teaching.model.json"><code>minimal-teaching.model.json</code></a></dd></div>
</dl>
</div>

<section id="tools">
<h2>Interactive tools</h2>
<p class="prose">Tools specific to <code>cycle-log</code> — kept here on the codec's hub so the platform navigation stays clean as more codecs are added.</p>
<div class="card-grid">${toolCards}</div>
</section>

<section id="specs">
<h2>Specification &amp; documentation</h2>
<dl class="facts">${docItems}</dl>
</section>

<section id="sample-files">
<h2>Sample records (${rows.length})</h2>
<p class="prose">Each ${TERMS.sample} in three forms: the JSON input model an app writes, the encoded card, and the FHIR R4 Bundle the codec expands it to.</p>
<div class="tablewrap">
<table class="samplefiles">
<thead><tr><th>Record</th><th>Input model</th><th>Card</th><th>FHIR Bundle</th></tr></thead>
<tbody>${sampleRows}</tbody>
</table>
</div>
<p class="note">Also published: <a href="examples/minimal-teaching.model.json">minimal-teaching.model.json</a>, the smallest useful example.</p>
</section>

${resultsSection(rows, "../../")}

<section id="codesystem">
<h2>Proposed CodeSystem (${codeSystem.concept.length} concepts)</h2>
<p class="prose">${esc(codeSystem.description)} Version ${esc(codeSystem.version)}, status ${esc(codeSystem.status)}. FHIR JSON: <a href="../../CodeSystem/cycle-log.json"><code>CodeSystem/cycle-log.json</code></a>, also served at its canonical address <a href="../../CodeSystem/cycle-log"><code>CodeSystem/cycle-log</code></a>.</p>
<details>
<summary>Show all ${codeSystem.concept.length} proposed concepts</summary>
<div class="tablewrap" tabindex="0" role="region" aria-label="Proposed concepts">
<table class="concepts"><thead><tr><th>Code</th><th>Display</th><th>Definition</th></tr></thead><tbody>${concepts}</tbody></table>
</div>
</details>
</section>`;

  return page({
    title: "cycle-log codec: SMART Health Cards Lab",
    description: `Hub for Codec #${codec.id} (cycle-log): interactive tools, JSON input model, FHIR R4 profiles, wire format, CodeSystem, and sample records.`,
    current: "codecs",
    root: "../../",
    css: "../../home.css",
    body,
    mainClass: "docpage",
  });
}
