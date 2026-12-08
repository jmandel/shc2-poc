/**
 * landing-ui.ts — Empty-state landing page, demo samples launcher, codec navigation,
 * QR code & link section rendering, and paste/drop input UI.
 *
 * Security invariants:
 *  - Uses canonical `esc()` from `site/shared/html.ts` for all interpolated strings.
 *  - Zero inline event-handler attributes.
 */
import type { ComposeHandoffPayload } from "../../site/shared/demo-store.ts";
import { esc } from "../../site/shared/html.ts";
import { shareHtml } from "../../site/shared/share.ts";
import { sampleTitle as cleanTitle } from "../../site/shared/terms.ts";
import { encodeQr, qrToSvg, type QrCode } from "../../src/qr.ts";
import { sha256Sync } from "../../src/sha256.ts";
import { bytesToDigits, SCHEME, toLinkText } from "../../src/transport.ts";
import {
  DEMO_CARDS,
  EXTENSIONS,
  GENERIC_CARDS,
  SAMPLE_CARDS,
  SAMPLE_LIST,
  type DemoCardKind,
} from "./load.ts";
import { activeLinkedFile, type ActiveRecordState } from "./trust-ui.ts";

const count = new Intl.NumberFormat("en-US");

export const OTHER_EXTENSIONS = EXTENSIONS.filter((e) => e.name !== "cycle-log");
export const HASH_CODEC_COUNT = OTHER_EXTENSIONS.length + 1; // +1 for hash-addressed cycle-log
export const TOTAL_CODEC_COUNT = HASH_CODEC_COUNT + 2; // +2 for registered baselines raw-json (id 1) & fhir-generic (id 2)
export const KNOWN_CODECS = new Set<string>(["raw-json", "fhir-generic", "cycle-log", ...EXTENSIONS.map((e) => e.name)]);

export function sampleTitle(name: string): string {
  return cleanTitle(SAMPLE_LIST.find((s) => s.name === name)?.title ?? "");
}

export function fmtWasmSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / 1000).toFixed(bytes >= 100_000 ? 0 : 1)} KB`;
}

export function sampleNav(active?: string, codecName?: string, activeDigits?: string): string {
  if (codecName === "fhir-generic") {
    const links = GENERIC_CARDS.map((g) => {
      const qr = g.qrL != null ? ` · Version ${g.qrL}-L` : "";
      const meta = ` (${count.format(g.cardBytes)} B${qr})`;
      return activeDigits === g.card
        ? `<li><b aria-current="page">${esc(g.name)}</b><span class="nav-meta">${esc(meta)}</span></li>`
        : `<li><a href="#${SCHEME}${g.card}">${esc(g.name)}</a><span class="nav-meta">${esc(meta)}</span></li>`;
    }).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other fhir-generic showcase cards</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="../compose/">Compose a custom card</a> · <a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a></p></nav>`;
  }
  const ext = codecName && codecName !== "cycle-log" ? EXTENSIONS.find((e) => e.name === codecName) : undefined;
  if (ext) {
    const links = ext.samples
      .map((s) => {
        const qr = s.qrL != null ? ` · Version ${s.qrL}-L` : "";
        const meta = ` (${count.format(s.cardBytes)} B${qr})`;
        return activeDigits === s.card
          ? `<li><b aria-current="page">${esc(s.name)}</b><span class="nav-meta">${esc(meta)}</span></li>`
          : `<li><a href="#${SCHEME}${s.card}">${esc(s.name)}</a><span class="nav-meta">${esc(meta)}</span></li>`;
      })
      .join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records (${esc(ext.title)})</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a> · <a href="../codecs/${encodeURIComponent(ext.name)}/">${esc(ext.name)} codec hub</a></p></nav>`;
  }
  if (codecName === "cycle-log") {
    const links = SAMPLE_LIST.map((s) =>
      s.name === active
        ? `<li><b aria-current="page">${esc(s.name)}</b></li>`
        : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`,
    ).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records (Menstrual &amp; Cycle Log)</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a> · <a href="../codecs/cycle-log/">cycle-log codec hub</a></p></nav>`;
  }
  return `<nav class="samples" aria-label="Viewer navigation"><p class="samples-hub-links"><a href="#">Browse all ${TOTAL_CODEC_COUNT} codecs &amp; demos</a> · <a href="../compose/">Compose a custom card</a> · <a href="../codecs/">Codec directory</a></p></nav>`;
}

export function renderCardSection(
  bytes: Uint8Array,
  bundleBytes: number,
  opened: "" | "qr" | "link",
  siteRootUrl: string,
): { html: string; qr: QrCode | null } {
  const digits = bytesToDigits(bytes);
  const cardBytes = bytes.length;
  const text = siteRootUrl + "#" + SCHEME;
  let qr: QrCode | null;
  try {
    qr = encodeQr(
      [
        { mode: "byte", data: text },
        { mode: "numeric", data: digits },
      ],
      { ecLevel: "L" },
    );
  } catch {
    qr = null;
  }
  const ratio = bundleBytes > 0 && cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  const size =
    bundleBytes > 0
      ? `${count.format(cardBytes)} bytes as a card; ${count.format(bundleBytes)} bytes decoded JSON${ratio && ratio > 1 ? ` (${count.format(ratio)} times larger)` : ""}.`
      : `${count.format(cardBytes)} bytes as a card.`;
  if (!qr) {
    const linkText = toLinkText(bytes, siteRootUrl + "#");
    return {
      qr: null,
      html:
        `<section class="cardqr cardqr-card" id="card">` +
        `<div class="cardqr-head"><h2>This record as a link</h2><span class="tag mono">${count.format(cardBytes)} B · shareable link</span></div>` +
        `<p class="cardqr-summary">${size} This card is too large for a single QR code (for example, when carrying a full inline post-quantum signature), so share it as a direct link instead.</p>` +
        shareHtml("copy-link", linkText, linkText.length) +
        `</section>`,
    };
  }
  const zone =
    qr.version <= 22
      ? "fits comfortably within standard SMART Health Cards size and scans reliably on any phone"
      : qr.version <= 25
        ? "slightly denser than a classic card, and scans cleanly from a phone screen"
        : qr.version <= 30
          ? "high density; best scanned from a sharp screen or printed page"
          : qr.version <= 35
            ? "print-density range (best printed at 4–5″ on matte paper; too dense for most phone screens)"
            : "exceeds the recommended print target (Version 35-L); consider trimming the record or using a linked record instead";
  const open =
    opened === "qr"
      ? `<p>This page was opened by scanning this QR code.</p>`
      : opened === "link"
        ? `<p>This page was opened from a shareable link; this QR code holds the exact same card.</p>`
        : `<p><a href="../#${SCHEME}${digits}" id="open-card">Open this record from its card</a> to decode all ${count.format(cardBytes)} bytes locally in your browser.</p>`;
  const alt = `QR code, Version ${qr.version}: a link to this site followed by this record as ${count.format(digits.length)} digits`;
  const svg = qrToSvg(qr, { border: 4 }).replace("<svg ", () => '<svg aria-hidden="true" ');
  return {
    qr,
    html:
      `<section class="cardqr cardqr-card" id="card">` +
      `<div class="cardqr-head"><h2>This record as a QR code</h2><span class="tag mono">Version ${qr.version}-L · ${count.format(cardBytes)} B</span></div>` +
      `<div class="cardqr-grid">` +
      `<div class="cardqr-stage"><div class="qr" role="img" aria-label="${esc(alt)}">${svg}</div><p class="cardqr-caption">Version ${qr.version}-L · ${qr.size}×${qr.size} modules · ${count.format(digits.length)} digits</p></div>` +
      `<div class="cardqr-panel">` +
      shareHtml("copy-link", toLinkText(bytes, siteRootUrl + "#"), (text + digits).length) +
      `</div>` +
      `</div>` +
      `<div class="cardqr-foot"><p class="cardqr-summary">${size}</p>` +
      `<details class="cardqr-details"><summary>QR Version ${qr.version}-L details &amp; offline scanning</summary>` +
      `<p class="note">QR Version ${qr.version}-L (${qr.size}×${qr.size} modules, error correction L): ${zone}. Scanning opens this page with ${count.format(digits.length)} digits after "#", so the record decodes entirely on your device and never touches a server.</p>${open}` +
      `</details></div>` +
      `</section>`,
  };
}

export function qrDialogHtml(qr: QrCode | null): string {
  if (!qr) return "";
  const svg = qrToSvg(qr, { border: 4 }).replace("<svg ", () => '<svg aria-hidden="true" ');
  return `<dialog class="qr-big" id="qr-big" aria-labelledby="qr-big-h"><div class="qr-big-top"><h2 id="qr-big-h">This record as a QR code</h2><button type="button" class="small" data-qr-close>Close</button></div>
<div class="qr" role="img" aria-label="QR code, Version ${qr.version}: a link to this site followed by this record">${svg}</div>
<p class="note">Hold your phone's camera to this code. Version ${qr.version}; ${qr.size} modules a side.</p></dialog>`;
}

export function openForm(): string {
  return `<section id="open"><h2>Open a card or FHIR Bundle</h2>
<p>Paste a card link (<code>${SCHEME}…</code>) or paste/drop <strong>any FHIR Bundle JSON</strong> anywhere on this page. Signed cards, linked records, and specialty clinical views are detected and verified locally in your browser.</p>
<textarea id="paste" rows="5" spellcheck="false" aria-label="FHIR Bundle JSON or card link"></textarea>
<p class="actions"><button type="button" id="show">Open record</button></p></section>`;
}

function demoKindClass(kind: DemoCardKind, isLinkForm = false): string {
  if (kind === "signed") return isLinkForm ? "demo-kind-signed" : "demo-kind-signed-es384";
  if (kind === "hash-listed") return "demo-kind-hash-listed";
  if (kind === "hash-listed-link") return "demo-kind-hash-listed-link";
  return "demo-kind-linked";
}

export function landing(): string {
  const demoCardsHtml = DEMO_CARDS.map((d) => {
    const sizeInfo =
      d.qrL != null
        ? `${count.format(d.cardBytes)} B · Version ${d.qrL}-L QR`
        : `${count.format(d.cardBytes)} B · Shareable link`;
    const extraBits: string[] = [sizeInfo];
    if (d.kind === "signed" && !d.isLinkForm) extraBits.push("Verifies offline · ES384");
    else if (d.kind === "signed" && d.isLinkForm) extraBits.push("Verifies offline · ML-DSA-65");
    else if (d.kind === "hash-listed" || d.kind === "hash-listed-link") extraBits.push("Online check · ML-DSA-65");
    if (d.shlPath) extraBits.push("Encrypted linked record");
    return `<a class="demo-card" href="${esc(d.viewerHash)}">
  <div class="demo-card-top">
    <span class="tag demo-mode-tag ${demoKindClass(d.kind, d.isLinkForm)}">${esc(d.modeBadge)}</span>
    <span class="demo-card-codec">${esc(d.codecName)}</span>
  </div>
  <h3>${esc(d.title)}</h3>
  <p class="demo-card-sub">${esc(d.subtitle)}</p>
  <p class="demo-card-meta">${esc(extraBits.join(" · "))}</p>
</a>`;
  }).join("");

  const sampleAuthShort = (authMode?: string): string =>
    authMode === "es384" ? " · ES384" : authMode === "hash-listed" ? " · ML-DSA-65" : "";

  const genericCardsHtml = GENERIC_CARDS.map((g) => {
    const qr = g.qrL != null ? `Version ${g.qrL}-L QR` : "Shareable link";
    const metaParts = [`${count.format(g.cardBytes)} B · ${qr}`];
    if (g.authMode === "es384") metaParts.push("Signed · ES384");
    else if (g.authMode === "hash-listed") metaParts.push("Hash-listed · ML-DSA-65");
    if (!g.shlinkOnly) {
      metaParts.push(`Compressed from ${count.format(g.origJsonBytes)} B FHIR`);
    } else {
      metaParts.push("Link only · no health data in QR");
    }
    return `<a class="generic-card" href="#${SCHEME}${g.card}">
  <div class="generic-card-top">
    <span class="tag generic-ver-tag">${esc(g.fhirVersion)}</span>
    <span class="demo-card-codec">${esc(g.name)}</span>
  </div>
  <h3>${esc(g.title)}</h3>
  <p class="demo-card-sub">${esc(g.subtitle)}</p>
  <p class="demo-card-meta">${esc(metaParts.join(" · "))}</p>
</a>`;
  }).join("");

  const extCards = OTHER_EXTENSIONS.map((ext) => {
    const sampleItems = ext.samples
      .map((s) => {
        const qr = s.qrL != null ? ` · Version ${s.qrL}-L` : "";
        const auth = sampleAuthShort(s.authMode);
        const featured = s.name === ext.featuredSample ? " is-featured" : "";
        return `<li><a class="ext-sample-link${featured}" href="#${SCHEME}${s.card}"><span class="ext-sample-main"><strong class="ext-sample-name">${esc(s.name)}</strong><span class="ext-sample-title">${esc(s.title)}</span></span><span class="ext-sample-meta">${count.format(s.cardBytes)} B${qr}${auth}</span></a></li>`;
      })
      .join("");
    return `<article class="ext-card">
<div class="ext-card-head">
  <div class="ext-card-title-row"><h3>${esc(ext.title)}</h3><a class="ext-hub-link" href="../codecs/${encodeURIComponent(ext.name)}/">Codec hub</a></div>
  <div class="ext-card-badges"><span class="tag ext-paradigm">${esc(ext.paradigm)}</span><span class="tag ext-wasm">${esc(fmtWasmSize(ext.wasmBytes))} WASM</span></div>
  <p class="ext-summary">${esc(ext.summary)}</p>
</div>
<ul class="ext-samples">${sampleItems}</ul>
</article>`;
  }).join("");

  const cycleFeaturedNames = ["power-tracker", "copper-iud", "pcos", "minimal"];
  const cycleSampleItems = cycleFeaturedNames
    .map((name) => {
      const c = SAMPLE_CARDS.get(name);
      if (!c) return "";
      const featured = name === "power-tracker" ? " is-featured" : "";
      return `<li><a class="ext-sample-link${featured}" href="#sample=${encodeURIComponent(name)}"><span class="ext-sample-main"><strong class="ext-sample-name">${esc(name)}</strong><span class="ext-sample-title">${esc(sampleTitle(name))}</span></span><span class="ext-sample-meta">${count.format(c.cardBytes)} B</span></a></li>`;
    })
    .filter(Boolean)
    .join("");
  const cycleCard = `<article class="ext-card">
<div class="ext-card-head">
  <div class="ext-card-title-row"><h3>Menstrual &amp; Cycle Log</h3><a class="ext-hub-link" href="../codecs/cycle-log/">Codec hub</a></div>
  <div class="ext-card-badges"><span class="tag ext-paradigm">Daily sparse longitudinal events</span><span class="tag ext-wasm">bundled offline</span></div>
  <p class="ext-summary">Multi-year menstrual cycles, bleeding flow, basal temperature, fertility tests, symptoms, and contraception history.</p>
</div>
<ul class="ext-samples">${cycleSampleItems}</ul>
</article>`;

  const rows = SAMPLE_LIST.map((s) => {
    const c = SAMPLE_CARDS.get(s.name)!;
    return `<tr><th scope="row"><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></th><td>${esc(sampleTitle(s.name))}</td><td class="n">${count.format(c.cardBytes)}</td><td class="n">${count.format(c.bundleBytes)}</td></tr>`;
  }).join("");

  return `<div class="pagehead"><h1 tabindex="-1">Viewer</h1>
<p class="lede">Open, verify, and inspect SMART Health Cards and FHIR records — entirely in your browser. Supports offline QR cards, encrypted linked records, and both classical (<code>ES384</code>) and post-quantum (<code>ML-DSA-65</code>) signatures.</p>
<p>Try any sample card below, scan a QR code, or paste any FHIR Bundle JSON to view it locally. Browse all ${TOTAL_CODEC_COUNT} codecs in the <a href="../codecs/">Codec directory</a>.</p></div>

<section id="pq-demos">
<div class="section-head-row">
  <h2>Featured Trust &amp; Link Demos</h2>
  <a class="button primary" href="../compose/">Build a Card →</a>
</div>
<p class="note">One example for each signing and linking pattern — from offline QR signatures to post-quantum hash lists and encrypted linked records. Click <strong>Tamper 1 bit</strong> on any verified card to see tamper detection in action, or build your own in the <a href="../compose/">Card Composer</a>.</p>
<div class="demo-grid">${demoCardsHtml}</div>
</section>

<section id="generic-codec">
<h2>General-purpose FHIR cards (<code>fhir-generic</code>)</h2>
<p class="note">Works with any FHIR R4, R4B, R5, or R6 Bundle — and with link-only cards — using built-in Zstd compression tuned for FHIR. Bundled offline in this viewer with no network fetches required.</p>
<div class="generic-grid">${genericCardsHtml}</div>
</section>

<section id="extensions">
<h2>Specialty clinical codecs (${HASH_CODEC_COUNT} domains)</h2>
<p class="note">Specialized WebAssembly codecs tuned for high-density clinical records like patient summaries, ECGs, CGM traces, and immunization logs. Each card verifies its codec's SHA-256 hash, decodes inside an isolated sandbox, and opens the matching clinical view automatically.</p>
<div class="ext-grid">${extCards}${cycleCard}</div>
<details class="cycle-all-samples" id="samples">
<summary>All ${SAMPLE_LIST.length} <code>cycle-log</code> sample records</summary>
<div class="tablewrap"><table><thead><tr><th>Record</th><th>What it is</th><th class="n">Card, bytes</th><th class="n">FHIR JSON, bytes</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="note">Each record's input model, card, and FHIR Bundle are also published on the <a href="../codecs/cycle-log/#sample-files">cycle-log codec hub</a>.</p>
</details>
</section>${openForm()}`;
}

/**
 * Builds the `ComposeHandoffPayload` and destination URL for the "Open in Compose" pivot
 * from the viewer's active record state.
 */
export function buildComposeHandoff(
  state: ActiveRecordState,
  fallbackHeading?: string,
): { handoff: ComposeHandoffPayload; targetUrl: string } {
  const { record } = state;
  const file = activeLinkedFile(state.resolvedShlink);
  const isRemote = state.viewMode === "remote" && Boolean(file);
  const activeBundle = isRemote ? file!.bundle : record.bundle;
  const activeText = isRemote ? file!.text : record.text;

  const rawCodecName = isRemote
    ? file?.remoteCodecName
    : state.source.kind === "shc2" && record.card
      ? record.card.codecName
      : state.source.kind === "sample"
        ? "cycle-log"
        : undefined;
  const codecName = rawCodecName && KNOWN_CODECS.has(rawCodecName) ? rawCodecName : undefined;

  let activeSampleName: string | undefined;
  let title: string | undefined;

  if (!isRemote) {
    if (state.source.kind === "sample") {
      activeSampleName = state.source.name;
      title = sampleTitle(state.source.name) || state.source.name;
    } else if (state.source.kind === "shc2" && record.card) {
      const digits = bytesToDigits(record.card.bytes);
      let innerDigits: string | undefined;
      const innerRaw = record.innerRawBody;
      if (innerRaw && record.envelope?.auth.kind !== "none") {
        const innerCard = new Uint8Array(innerRaw.length + 2);
        innerCard.set(innerRaw, 0);
        innerCard.set(sha256Sync(innerRaw).subarray(0, 2), innerRaw.length);
        innerDigits = bytesToDigits(innerCard);
      }
      const matchesCard = (cardDigits: string) =>
        cardDigits === digits || (innerDigits != null && cardDigits === innerDigits);

      if (codecName === "fhir-generic") {
        const g = GENERIC_CARDS.find((x) => matchesCard(x.card));
        if (g) {
          activeSampleName = g.name;
          title = g.title;
        }
      } else if (codecName === "cycle-log") {
        const s = SAMPLE_LIST.find((x) => {
          const d = SAMPLE_CARDS.get(x.name)?.digits;
          return d != null && matchesCard(d);
        });
        if (s) {
          activeSampleName = s.name;
          title = sampleTitle(s.name) || s.name;
        }
      } else if (codecName) {
        const ext = EXTENSIONS.find((e) => e.name === codecName);
        const s = ext?.samples.find((x) => matchesCard(x.card));
        if (s) {
          activeSampleName = s.name;
          title = s.title;
        }
      }
      if (!title) {
        const demo = DEMO_CARDS.find((d) => d.cardBody === digits);
        if (demo) title = demo.title;
      }
    }
  } else if (record.shlink?.label) {
    title = record.shlink.label;
  }

  if (!title && fallbackHeading) {
    title = fallbackHeading;
  }

  const bundleJson = activeBundle
    ? JSON.stringify(activeBundle, null, 2)
    : activeText && activeText.trim().startsWith("{")
      ? activeText
      : undefined;

  const handoffShlink = record.shlink?.url
    ? { url: record.shlink.url, ...(record.shlink.label ? { label: record.shlink.label } : {}) }
    : undefined;

  const handoff: ComposeHandoffPayload = codecName
    ? {
        kind: codecName === "fhir-generic" ? "fhir-bundle" : "codec-preset",
        codec: codecName,
        ...(activeSampleName ? { sample: activeSampleName } : {}),
        ...(bundleJson ? { bundleJson } : {}),
        ...(title ? { title } : {}),
        ...(handoffShlink ? { shlink: handoffShlink } : {}),
      }
    : {
        kind: "fhir-bundle",
        ...(bundleJson ? { bundleJson } : {}),
        ...(title ? { title } : {}),
        ...(handoffShlink ? { shlink: handoffShlink } : {}),
      };

  const targetUrl = codecName
    ? `../compose/?from=view&codec=${encodeURIComponent(codecName)}${activeSampleName ? `&sample=${encodeURIComponent(activeSampleName)}` : ""}`
    : "../compose/?from=view";

  return { handoff, targetUrl };
}
