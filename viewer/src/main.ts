/**
 * main.ts — SHC vNext universal viewer boot & UI orchestration.
 *
 * Features:
 * - FHIR-native `canRender(bundle): priority` plugin dispatch (with multi-domain tabs)
 * - Verify-before-decode post-quantum ML-DSA-65 trust banners (Modes A, D, E, F, E+F)
 * - Live `Tamper 1 bit` cryptographic refusal demo (recomputes 2-byte outer check so ML-DSA-65 catches it!)
 * - Live 1A Embedded SMART Health Link decryption (AES-256-GCM + ML-DSA-65 + shc2_sha256 binding)
 * - Upgraded landing page with Post-Quantum Auth Demos + 7 SHA-256 extensions + Codec #1 + universal FHIR paste
 */
import { sampleTitle as cleanTitle } from "../../site/shared/terms.ts";
import { analyse, type Analysis } from "./derive.ts";
import {
  CardError,
  codecModule,
  DEMO_CARDS,
  demoFetch,
  EXTENSIONS,
  GENERIC_CARDS,
  loadRecord,
  NoSource,
  resolveAndVerifyShlink,
  SAMPLE_CARDS,
  SAMPLE_LIST,
  sourceFromLocation,
  UnknownLink,
  type AuthStatus,
  type CardInfo,
  type ResolvedShlinkResult,
  type ShlPayload,
  type Source,
} from "./load.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { encodeQr, qrToSvg, type QrCode } from "../../src/qr.ts";
import { bytesToDigits, digitsToBytes, SCHEME, toLinkText } from "../../src/transport.ts";
import { sha256Sync } from "../../src/sha256.ts";
import type { ParsedEnvelope } from "../../src/card.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { fmtRange } from "./dates.ts";
import { esc, renderRecord, type Chart, type PastedInfo } from "./render.ts";
import { attachDayPanel, detachDayPanel, endPreview, isPinned, pin, pinnedDay, preview, remark, stepKey, unpin } from "./daypanel.ts";
import { transformBundle, type ViewModel } from "./transform.ts";
import {
  registerPlugin,
  resolvePlugins,
  scoreCgmAgp,
  scoreCycleLog,
  scoreDentalChart,
  scoreEcgStrip,
  scoreIps,
  scorePgxCpic,
  scoreVisionRx,
  type RenderContext,
  type RenderedView,
  type ResolvedPlugin,
} from "./renderers.ts";
import { renderEcgStrip } from "./plugins/ecg-strip.ts";
import { renderCgmAgp } from "./plugins/cgm-agp.ts";
import { renderVisionRx } from "./plugins/vision-rx.ts";
import { renderDentalChart } from "./plugins/dental-chart.ts";
import { renderPgxCpic } from "./plugins/pgx-cpic.ts";
import { renderIpsSummary } from "./plugins/ips-summary.ts";

/** The cycle-log paste lifter, loaded lazily only when a pasted Bundle matches cycle-log. */
type PasteModule = typeof import("./paste.ts");
let pasteModule: PasteModule | null = null;
const loadPaste = async () => (pasteModule ??= await import("./paste.ts"));
/** The text of the Bundle last pasted or dropped, kept in memory only: the fit page link hands it over. */
let pastedText = "";

const app = document.getElementById("app")!;
let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;

interface ActiveRecordState {
  source: Source;
  offlineBundle: any | null;
  offlineText: string;
  shlink?: ShlPayload;
  card: CardInfo | null;
  envelope: ParsedEnvelope | null;
  auth: AuthStatus;
  pasted?: PastedInfo;
  resolvedShlink: ResolvedShlinkResult | null;
  unboundShlinkResult: ResolvedShlinkResult | null;
  viewMode: "offline" | "remote";
  activePluginId: string | null;
  shlLoading: boolean;
  shlError: string | null;
}

let activeState: ActiveRecordState | null = null;

const count = new Intl.NumberFormat("en-US");
const sampleTitle = (name: string) => cleanTitle(SAMPLE_LIST.find((s) => s.name === name)?.title ?? "");
const siteRoot = () => new URL("../", location.href).href.replace(/#.*$/, "");

function fmtWasmSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / 1000).toFixed(bytes >= 100_000 ? 0 : 1)} KB`;
}

function fmtExpDate(exp?: number): string {
  if (exp == null || !Number.isFinite(exp)) return "";
  try {
    return new Date(exp * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return String(exp);
  }
}

/* ---------- Register all 7 FHIR-native clinical visualization plugins ---------- */

registerPlugin({
  id: "cycle-log",
  label: "Cycle & Symptom Log",
  canRender: scoreCycleLog,
  render: (ctx: RenderContext): RenderedView => {
    const vm = transformBundle(ctx.bundle);
    const a = analyse(vm);
    const { html, charts } = renderRecord(vm, a, ctx.label, {
      origin: ctx.source.kind === "sample" ? "sample" : ctx.source.kind === "shc2" ? "card" : "pasted",
      pasted: ctx.pasted,
      hasCard: ctx.hasCard,
      cardBytes: ctx.cardBytes,
      bundleBytes: ctx.bundleBytes,
      qrVersion: ctx.qrVersion,
    });
    current = { vm, a, charts };
    const cap = vm.window.days > 0 ? `Cycle record, ${fmtRange(vm.window.start, vm.window.end)}` : "Cycle record";
    const file = vm.window.days > 0 ? `cycle-record-${vm.window.start}_${vm.window.end}-qr.png` : "cycle-record-qr.png";
    const downloadName = `cycle-log-${ctx.source.kind === "sample" ? ctx.source.name : ctx.source.kind === "shc2" ? "card" : "pasted"}.fhir.json`;
    return {
      html,
      hasDayPanel: true,
      shareCaption: { caption: cap, filename: file },
      downloadName,
      onMount: () => {
        drawCharts();
        attachDayPanel(vm, a);
      },
    };
  },
});

registerPlugin({ id: "ips-summary", label: "Patient Summary (IPS)", canRender: scoreIps, render: renderIpsSummary });
registerPlugin({ id: "vision-rx", label: "Vision Prescription", canRender: scoreVisionRx, render: renderVisionRx });
registerPlugin({ id: "ecg-strip", label: "ECG Rhythm Strip", canRender: scoreEcgStrip, render: renderEcgStrip });
registerPlugin({ id: "cgm-agp", label: "CGM / AGP", canRender: scoreCgmAgp, render: renderCgmAgp });
registerPlugin({ id: "pgx-cpic", label: "Pharmacogenomics (CPIC)", canRender: scorePgxCpic, render: renderPgxCpic });
registerPlugin({ id: "dental-chart", label: "Dental & Periodontal Chart", canRender: scoreDentalChart, render: renderDentalChart });

/* ---------- Trust Banner (orthogonal to clinical visualization) ---------- */

function trustBannerHtml(state: ActiveRecordState): string {
  const { auth, shlink, resolvedShlink, offlineBundle } = state;

  // Upgraded Mode F (or Mode E+F) verified via remote ML-DSA-65 .smart-health-card
  if (resolvedShlink?.verifiedShc) {
    const shc = resolvedShlink.verifiedShc;
    const isAlsoModeE = auth.kind === "hash-bucket-verified";
    const title = isAlsoModeE
      ? `Post-Quantum Verified · Mode E Hash Bucket + SHLink ML-DSA-65${shc.shc2Bound ? " (shc2_sha256 bound)" : ""}`
      : `Post-Quantum Verified · SHLink ML-DSA-65${shc.shc2Bound ? " (shc2_sha256 bound)" : ""}`;
    const bits: string[] = [];
    if (shc.iss) bits.push(`Issuer: <code>${esc(shc.iss)}</code>`);
    if (shc.kid) bits.push(`kid <code>${esc(shc.kid.slice(0, 12))}…</code>`);
    if (resolvedShlink.engine) bits.push(`Engine: <strong>${esc(resolvedShlink.engine)}</strong>`);
    if (shc.shc2Bound && shc.shc2Sha256) {
      bits.push(`Bound to offline QR: <code>shc2_sha256=${esc(shc.shc2Sha256.slice(0, 14))}…</code>`);
    }
    return `<div class="trust-banner trust-verified" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✓</span>
  <div class="trust-text">
    <p class="trust-title">${esc(title)}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
    ${shc.shc2Bound ? `<p class="trust-note">The remote signed SMART Health Card cryptographically binds via <code>shc2_sha256</code> to the exact offline QR bytes scanned.</p>` : ""}
  </div>
</div>
</div>`;
  }

  // Mode D: Inline ML-DSA-65 verified BEFORE decode
  if (auth.kind === "inline-verified") {
    const bits = [
      `Issuer: <code>${esc(auth.iss)}</code>`,
      `kid <code>${esc((auth.kid ?? auth.kidPrefixHex).slice(0, 16))}…</code>`,
      `Engine: <strong>${esc(auth.engine)}</strong>`,
      `Verified <strong>before</strong> WASM decode`,
    ];
    return `<div class="trust-banner trust-verified" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✓</span>
  <div class="trust-text">
    <p class="trust-title">Post-Quantum Verified · Inline ML-DSA-65</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
  </div>
  <div class="trust-actions">
    <button type="button" class="small tamper-btn" data-tamper-card>Tamper 1 bit (test verify-before-decode)</button>
  </div>
</div>
</div>`;
  }

  // Mode E (or Mode E+F): k-anonymous ML-DSA-65 hash bucket verified
  if (auth.kind === "hash-bucket-verified") {
    const isShlOnly = Boolean(shlink && !offlineBundle);
    const title = isShlOnly
      ? "Post-Quantum Verified · ML-DSA-65 Hash Bucket (Authenticated Health Link)"
      : "Post-Quantum Verified · ML-DSA-65 Hash Bucket";
    const bits = [
      `Issuer: <code>${esc(auth.iss)}</code>`,
      `k-anonymous 2-byte prefix <code>0x${esc(auth.prefix)}</code>`,
      ...(auth.kid ? [`kid <code>${esc(auth.kid.slice(0, 12))}…</code>`] : []),
      `Engine: <strong>${esc(auth.engine)}</strong>`,
      ...(auth.localDemoBucket ? [`local browser demo bucket`] : []),
    ];
    return `<div class="trust-banner trust-verified" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✓</span>
  <div class="trust-text">
    <p class="trust-title">${esc(title)}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
    ${isShlOnly ? `<p class="trust-note">The embedded SMART Health Link URL, AES-256-GCM key, and label were authenticated by the issuer <strong>before</strong> any HTTP fetch.</p>` : ""}
  </div>
  <div class="trust-actions">
    <button type="button" class="small tamper-btn" data-tamper-card>Tamper 1 bit</button>
  </div>
</div>
</div>`;
  }

  // Mode E: Offline (issuer hash bucket unreachable)
  if (auth.kind === "hash-bucket-offline") {
    return `<div class="trust-banner trust-warn" role="status" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">!</span>
  <div class="trust-text">
    <p class="trust-title">Offline — issuer hash bucket unreachable</p>
    <p class="trust-meta">Issuer: <code>${esc(auth.iss)}</code> · prefix <code>0x${esc(auth.prefix)}</code> · ${esc(auth.reason)}</p>
  </div>
</div>
</div>`;
  }

  // Mode E: Verification FAILED (hash missing, revoked, expired, or invalid bucket signature)
  if (auth.kind === "hash-bucket-failed") {
    const label = auth.revoked
      ? "REVOKED by issuer · ML-DSA-65 Hash Bucket"
      : auth.expired
        ? "Verification FAILED · Hash Bucket Expired"
        : "Verification FAILED · ML-DSA-65 Hash Bucket";
    const bits = [
      `Issuer: <code>${esc(auth.iss)}</code>`,
      `prefix <code>0x${esc(auth.prefix)}</code>`,
      esc(auth.reason),
      ...(auth.localDemoBucket ? [`local browser demo bucket`] : []),
    ];
    return `<div class="trust-banner trust-failed" role="alert" id="trust-banner">
<div class="trust-main">
  <span class="trust-icon" aria-hidden="true">✕</span>
  <div class="trust-text">
    <p class="trust-title">${esc(label)}</p>
    <p class="trust-meta">${bits.join(" · ")}</p>
  </div>
</div>
</div>`;
  }

  // Mode A: Unsigned `#shc2:/` card
  if (state.source.kind === "shc2") {
    const extra = shlink
      ? ` · Resolve embedded SMART Health Link below to verify issuer <code>ML-DSA-65</code> signature`
      : "";
    return `<div class="trust-pill" id="trust-banner"><span class="trust-dot" aria-hidden="true"></span><span>Unsigned card · patient-reported / unverified${extra}</span></div>`;
  }

  return "";
}

/* ---------- 1A Embedded SMART Health Link Panel & Hybrid Toggle Bar ---------- */

function shlinkPanelHtml(state: ActiveRecordState): string {
  const { shlink, resolvedShlink, viewMode, offlineBundle, shlLoading, shlError } = state;
  if (!shlink) return "";

  if (resolvedShlink?.primaryBundle) {
    const isRemote = viewMode === "remote";
    const remoteBytes = new TextEncoder().encode(resolvedShlink.primaryText).length;
    const remoteEntries = Array.isArray(resolvedShlink.primaryBundle?.entry) ? resolvedShlink.primaryBundle.entry.length : 0;
    const toggleBtn = offlineBundle
      ? isRemote
        ? `<button type="button" class="small" data-shl-mode="offline">Switch to Offline QR Preview</button>`
        : `<button type="button" class="small primary" data-shl-mode="remote">Switch to Full Verified Remote Record</button>`
      : "";
    return `<div class="shl-toggle-bar" id="shl-panel" role="region" aria-label="SMART Health Link record switch">
<div class="shl-toggle-info">
  <span class="tag shl-badge">${isRemote ? "Viewing: Full Verified Remote Record" : "Viewing: Offline QR Preview"}</span>
  <span class="shl-toggle-meta">${esc(shlink.label ?? "Linked SMART Health Card")} · ${count.format(remoteEntries)} resources (${count.format(remoteBytes)} B)</span>
</div>
${toggleBtn ? `<div class="shl-toggle-actions">${toggleBtn}</div>` : ""}
</div>`;
  }

  const flags = shlink.flag ?? "";
  const needsPasscode = flags.includes("P");
  const modeLabel = flags.includes("U") ? "Direct GET (flag U)" : "Manifest POST";
  const expStr = fmtExpDate(shlink.exp);

  const unboundHint = state.unboundShlinkResult
    ? `<p class="shl-unbound-action"><button type="button" class="small" id="shl-open-unbound">View decrypted remote record anyway (ML-DSA-65 valid, not bound to this QR)</button></p>`
    : "";
  return `<section class="shl-panel" id="shl-panel" aria-labelledby="shl-panel-h">
<div class="shl-panel-head">
  <div>
    <p class="shl-kicker">Embedded 1A SMART Health Link</p>
    <h2 id="shl-panel-h">${esc(shlink.label ?? "Linked Full Health Record")}</h2>
  </div>
  <div class="shl-badges">
    <span class="tag shl-enc-tag">AES-256-GCM</span>
    <span class="tag">${esc(modeLabel)}</span>
    ${expStr ? `<span class="tag">Expires ${esc(expStr)}</span>` : ""}
  </div>
</div>
<p class="shl-url"><code>${esc(shlink.url)}</code></p>
${offlineBundle
  ? `<p class="shl-desc">This hybrid card already opened its offline preview below. Fetch the embedded SMART Health Link to decrypt the full remote FHIR record and verify its <code>ML-DSA-65</code> signature + <code>shc2_sha256</code> binding.</p>`
  : `<p class="shl-desc">This compact SHLink-only card carries zero inline PHI. Click below to fetch the encrypted JWE, decrypt it locally with the embedded 256-bit key, and verify its <code>ML-DSA-65</code> signature + <code>shc2_sha256</code> binding.</p>`}
${needsPasscode ? `<p class="shl-passcode"><label for="shl-passcode">Passcode: </label><input id="shl-passcode" type="password" autocomplete="off" placeholder="Enter SHLink passcode"></p>` : ""}
<div class="shl-actions">
  <button type="button" class="primary" id="shl-fetch"${shlLoading ? " disabled" : ""}>${shlLoading ? "Fetching & decrypting AES-256-GCM JWE…" : "Fetch & decrypt linked record"}</button>
</div>
${shlError ? `<div class="shl-error" role="alert"><p><strong>Could not resolve SMART Health Link:</strong> ${esc(shlError)}</p>${unboundHint}</div>` : ""}
</section>`;
}

/* ---------- Multi-Domain FHIR Plugin Tab Strip ---------- */

function pluginTabsHtml(matches: ResolvedPlugin[], activeId: string): string {
  const domainMatches = matches.filter((m) => !m.isGeneric);
  if (domainMatches.length <= 1) return "";
  const buttons = matches.map((m) => {
    const active = m.id === activeId;
    return `<button type="button" role="tab" aria-selected="${active ? "true" : "false"}" class="plugin-tab${active ? " is-active" : ""}" data-plugin-tab="${esc(m.id)}">${esc(m.label)}${!m.isGeneric ? ` <span class="tab-score">${m.priority}</span>` : ""}</button>`;
  }).join("");
  return `<div class="plugin-tabs" role="tablist" aria-label="Matching clinical views for this FHIR Bundle"><span class="plugin-tabs-label">Multi-domain FHIR Bundle:</span>${buttons}</div>`;
}

/* ---------- Navigation, QR section, Paste Form, and Landing Page ---------- */

function sampleNav(active?: string, codecName?: string, activeDigits?: string): string {
  if (codecName === "fhir-generic") {
    const links = GENERIC_CARDS.map((g) => {
      const qr = g.qrL != null ? ` · V${g.qrL}-L` : "";
      const meta = ` (${count.format(g.cardBytes)} B${qr})`;
      return activeDigits === g.card
        ? `<li><b aria-current="page">${esc(g.name)}</b><span class="nav-meta">${esc(meta)}</span></li>`
        : `<li><a href="#${SCHEME}${g.card}">${esc(g.name)}</a><span class="nav-meta">${esc(meta)}</span></li>`;
    }).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other Registered Codec #1 (fhir-generic) showcase cards</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="../compose/">Compose a custom card</a> · <a href="#">Browse all ${EXTENSIONS.length + 2} codecs &amp; PQ demos</a></p></nav>`;
  }
  const ext = codecName ? EXTENSIONS.find((e) => e.name === codecName) : undefined;
  if (ext) {
    const links = ext.samples.map((s) => {
      const qr = s.qrL != null ? ` · V${s.qrL}-L` : "";
      const meta = ` (${count.format(s.cardBytes)} B${qr})`;
      return activeDigits === s.card
        ? `<li><b aria-current="page">${esc(s.name)}</b><span class="nav-meta">${esc(meta)}</span></li>`
        : `<li><a href="#${SCHEME}${s.card}">${esc(s.name)}</a><span class="nav-meta">${esc(meta)}</span></li>`;
    }).join("");
    return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records (${esc(ext.title)})</h2><ul class="inline">${links}</ul><p class="samples-hub-links"><a href="#">Browse all ${EXTENSIONS.length + 2} codecs &amp; PQ demos</a> · <a href="../codecs/${encodeURIComponent(ext.name)}/">${esc(ext.name)} codec hub</a></p></nav>`;
  }
  const links = SAMPLE_LIST.map((s) => s.name === active ? `<li><b aria-current="page">${esc(s.name)}</b></li>` : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`).join("");
  return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records</h2><ul class="inline">${links}</ul></nav>`;
}

let shownQr: QrCode | null = null;
function cardSection(bytes: Uint8Array, bundleBytes: number, opened: "" | "qr" | "link"): string {
  const digits = bytesToDigits(bytes), cardBytes = bytes.length;
  const text = siteRoot() + "#" + SCHEME;
  let qr;
  try { qr = encodeQr([{ mode: "byte", data: text }, { mode: "numeric", data: digits }], { ecLevel: "L" }); } catch { qr = null; }
  shownQr = qr;
  const ratio = bundleBytes > 0 && cardBytes > 0 ? Math.round(bundleBytes / cardBytes) : null;
  const size = bundleBytes > 0
    ? `${count.format(cardBytes)} bytes as a card; ${count.format(bundleBytes)} bytes decoded JSON${ratio && ratio > 1 ? ` (${count.format(ratio)} times larger)` : ""}.`
    : `${count.format(cardBytes)} bytes as a card.`;
  if (!qr) {
    return `<section class="cardqr" id="card"><h2>This record as a link</h2><p>${size} Because it carries an inline post-quantum signature or exceeds QR capacity with the site's address in front, share it as a <code>shc2:/b/</code> link.</p>` +
      shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), toLinkText(bytes, siteRoot() + "#").length) + `</section>`;
  }
  const zone = qr.version <= 22 ? "within the size SMART Health Cards 1.x uses" : qr.version <= 25 ? "a little larger than SMART Health Cards 1.x allows; a phone reads it from a screen" : qr.version <= 30 ? "dense; read from a screen in an emulator test, not yet tried with a physical phone" : "very dense; larger than any code tested for live scanning";
  const open = opened === "qr" ? `<p>This page was opened from this code.</p>` : opened === "link" ? `<p>This page was opened from a link to this card; the code holds the same card as digits.</p>` : `<p><a href="../#${SCHEME}${digits}" id="open-card">Open this record from its card</a>: the page decodes the ${count.format(cardBytes)} bytes with a WebAssembly codec and shows the result.</p>`;
  const alt = `QR code, version ${qr.version}: a link to this site followed by this record as ${count.format(digits.length)} digits`;
  return `<section class="cardqr" id="card"><h2>This record as a QR code</h2>` +
    `<div class="qr" role="img" aria-label="${esc(alt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` +
    shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), (text + digits).length) + `<p>${size}</p>` +
    `<p class="note">QR version ${qr.version}, ${qr.size} modules a side, error correction level L: ${zone}. The code is a link to this site followed by ${count.format(digits.length)} digits. A phone camera opens the page, which decodes the record on the device; the digits come after "#" in the link, so they are never sent to a server.</p>${open}</section>`;
}

function qrDialog(): string {
  if (!shownQr) return "";
  return `<dialog class="qr-big" id="qr-big" aria-labelledby="qr-big-h"><div class="qr-big-top"><h2 id="qr-big-h">This record as a QR code</h2><button type="button" class="small" data-qr-close>Close</button></div>
<div class="qr" role="img" aria-label="QR code, version ${shownQr.version}: a link to this site followed by this record">${qrToSvg(shownQr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
<p class="note">Hold the phone's camera to this code. Version ${shownQr.version}; ${shownQr.size} modules a side.</p></dialog>`;
}

function openForm(): string {
  return `<section id="open"><h2>Open a card or FHIR Bundle</h2>
<p>Paste a card's link or <code>${SCHEME}</code> text (for any registered, SHA-256 extension, or <code>ML-DSA-65</code> signed card), or paste / drop <strong>any FHIR R4 or R5 Bundle JSON</strong> (IPS, ECG, CGM, Vision, Dental, PGx, CycleLog, or generic FHIR) anywhere on this page. Everything runs locally in this browser.</p>
<textarea id="paste" rows="5" spellcheck="false" aria-label="Bundle JSON, or a card's link"></textarea>
<p class="actions"><button type="button" id="show">Show</button> <a class="button" href="../compose/">Open Interactive Card Composer →</a></p>
<p class="note">Using Codec #2 (<code>cycle-log</code>) with a calendar export? <a href="../codecs/cycle-log/import/">Import a calendar file (.ics)</a>.</p></section>`;
}

function demoModeClass(mode: string): string {
  if (mode === "D") return "demo-mode-d";
  if (mode === "E") return "demo-mode-e";
  if (mode === "E+F") return "demo-mode-ef";
  return "demo-mode-f";
}

function landing(): string {
  const demoCardsHtml = DEMO_CARDS.map((d) => {
    const sizeInfo = d.qrL != null
      ? `${count.format(d.cardBytes)} B · V${d.qrL}-L QR`
      : `${count.format(d.cardBytes)} B · shc2:/b/ link`;
    const extraBits: string[] = [sizeInfo];
    if (d.hashPrefix) extraBits.push(`prefix 0x${d.hashPrefix}`);
    if (d.shlPath) extraBits.push(`AES-256-GCM SHLink`);
    return `<a class="demo-card" href="${esc(d.viewerHash)}">
  <div class="demo-card-top">
    <span class="tag demo-mode-tag ${demoModeClass(d.mode)}">${esc(d.modeBadge)}</span>
    <span class="demo-card-codec">${esc(d.codecName)}</span>
  </div>
  <h3>${esc(d.title)}</h3>
  <p class="demo-card-sub">${esc(d.subtitle)}</p>
  <p class="demo-card-meta">${esc(extraBits.join(" · "))}</p>
</a>`;
  }).join("");

  const genericCardsHtml = GENERIC_CARDS.map((g) => {
    const qr = g.qrL != null ? `V${g.qrL}-L QR` : "shc2:/b/ link";
    const metaParts = [`${count.format(g.cardBytes)} B · ${qr}`];
    if (!g.shlinkOnly) {
      metaParts.push(`${count.format(g.origJsonBytes)} B FHIR`);
      if (g.savedBytes > 0) metaParts.push(`-${count.format(g.savedBytes)} B via resource:#`);
    } else {
      metaParts.push("Zero inline PHI");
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

  const extCards = EXTENSIONS.map((ext) => {
    const sampleItems = ext.samples.map((s) => {
      const qr = s.qrL != null ? ` · V${s.qrL}-L` : "";
      const featured = s.name === ext.featuredSample ? " is-featured" : "";
      return `<li><a class="ext-sample-link${featured}" href="#${SCHEME}${s.card}"><span class="ext-sample-main"><strong class="ext-sample-name">${esc(s.name)}</strong><span class="ext-sample-title">${esc(s.title)}</span></span><span class="ext-sample-meta">${count.format(s.cardBytes)} B${qr}</span></a></li>`;
    }).join("");
    return `<article class="ext-card">
<div class="ext-card-head">
  <div class="ext-card-title-row"><h3>${esc(ext.title)}</h3><a class="ext-hub-link" href="../codecs/${encodeURIComponent(ext.name)}/">Codec hub</a></div>
  <div class="ext-card-badges"><span class="tag ext-paradigm">${esc(ext.paradigm)}</span><span class="tag ext-wasm">${esc(fmtWasmSize(ext.wasmBytes))} WASM</span></div>
  <p class="ext-summary">${esc(ext.summary)}</p>
</div>
<ul class="ext-samples">${sampleItems}</ul>
</article>`;
  }).join("");

  const rows = SAMPLE_LIST.map((s) => {
    const c = SAMPLE_CARDS.get(s.name)!;
    return `<tr><th scope="row"><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></th><td>${esc(sampleTitle(s.name))}</td><td class="n">${count.format(c.cardBytes)}</td><td class="n">${count.format(c.bundleBytes)}</td></tr>`;
  }).join("");

  return `<div class="pagehead"><h1 tabindex="-1">Viewer</h1>
<p class="lede">Universal SMART Health Cards Lab viewer with FHIR-native clinical plugin dispatch, registered Codec #1 (<code>fhir-generic</code>) and Codec #2 (<code>cycle-log</code>), permissionless SHA-256 WASM codecs in isolated Web Workers, 1A Embedded SMART Health Links, and live FIPS 204 <code>ML-DSA-65</code> post-quantum verification.</p>
<p>Open any live post-quantum demo, Codec #1 universal FHIR card, or extension sample below, scan a <code>#${SCHEME}</code> QR code, or paste any FHIR R4/R5 Bundle. Everything decodes, decrypts, and verifies locally in this browser. Browse all ${EXTENSIONS.length + 2} codecs in the <a href="../codecs/">Codec directory</a>.</p></div>

<section id="pq-demos">
<div class="section-head-row">
  <h2>Post-Quantum Auth &amp; 1A Embedded SHLink Live Demos</h2>
  <a class="button primary" href="../compose/">Open Interactive Card Composer →</a>
</div>
<p class="note">Every card below uses real FIPS 204 <code>ML-DSA-65</code> cryptography verified via WebCrypto or our policy-pinned 14 KB <code>verify/ml-dsa-65.wasm</code> fallback (works identically over HTTPS, localhost, and plain HTTP on Tailnet). Try the <strong>Tamper 1 bit</strong> button inside any Mode D or Mode E card to see cryptographic refusal live, or build &amp; sign your own cards live in the <a href="../compose/">Card Composer</a>.</p>
<div class="demo-grid">${demoCardsHtml}</div>
</section>

<section id="generic-codec">
<h2>Registered Codec #1 (<code>fhir-generic</code> · <code>0x01</code>)</h2>
<p class="note">Universal multi-FHIR-version (R4/R4B/R5/R6) + <code>1A</code> SHLink baseline codec backed by Zstd-19 with a trained 112 KiB multi-version FHIR dictionary and automatic deep <code>resource:#</code> reference rewriting. Embedded offline in this viewer — zero network fetches.</p>
<div class="generic-grid">${genericCardsHtml}</div>
</section>

<section id="extensions">
<h2>SHA-256 Extension Codecs (${EXTENSIONS.length} domains)</h2>
<p class="note">Each link opens a real <code>#${SCHEME}</code> QR card whose header names its codec by SHA-256 hash. The viewer fetches <code>../codecs/sha256/&lt;hex&gt;.wasm</code> on first use, verifies its SHA-256 digest, runs it in a 2-second isolated Web Worker, and dispatches purely on the resulting FHIR Bundle.</p>
<div class="ext-grid">${extCards}</div>
</section>

<section id="samples">
<h2>Registered Codec #2 (<code>cycle-log</code> · <code>0x02</code>): ${SAMPLE_LIST.length} synthetic sample records</h2>
<div class="tablewrap"><table><thead><tr><th>Record</th><th>What it is</th><th class="n">Card, bytes</th><th class="n">FHIR JSON, bytes</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="note">Each record page shows its QR code and can reopen itself from that code. Each record's input model, card and FHIR Bundle are published on the <a href="../codecs/cycle-log/#sample-files">cycle-log codec hub</a>.</p>
</section>${openForm()}`;
}

function drawCharts() {
  if (!current) return;
  const fontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  for (const c of current.charts) {
    const el = app.querySelector<HTMLElement>(`[data-chart="${c.id}"]`);
    if (!el) continue;
    const w = Math.floor(el.clientWidth);
    if (w <= 0) continue;
    if (el.dataset.w === String(w)) continue;
    el.dataset.w = String(w);
    el.innerHTML = c.draw(w, fontPx);
  }
  remark();
}

function showError(msg: string, heading: string, advice = "") {
  const isSigFail = /ML-DSA-65 signature verification failed/i.test(msg);
  const backBtn = isSigFail ? `<p class="actions"><button type="button" class="small" data-history-back>← Back to valid card</button></p>` : "";
  app.innerHTML = `<div class="pagehead"><h1>Viewer</h1></div><div class="error" role="alert" tabindex="-1" id="error"><p><b>${esc(heading)}</b></p><p>${esc(msg)}</p>${advice ? `<p>${esc(advice)}</p>` : ""}${backBtn}</div>${sampleNav()}${openForm()}`;
  const e = document.getElementById("error")!;
  window.scrollTo(0, 0);
  e.focus({ preventScroll: true });
}
const CARD_HEADING = "This code or link could not be opened.";
const CARD_ADVICE = "Ask the person to show the code again, or to send the link again.";

const savedY = () => (history.state && typeof history.state.y === "number" ? history.state.y as number : null);

/* ---------- Load & Dispatch ---------- */

async function show(source: Source, focusResult = false) {
  pasteModule?.closePasted();
  detachDayPanel();
  document.body.classList.remove("has-day");
  const restoreY = savedY();

  let rec;
  try {
    rec = await loadRecord(source);
  } catch (e) {
    current = null;
    activeState = null;
    app.classList.remove("opening");
    if (e instanceof NoSource) {
      app.innerHTML = landing();
      if (focusResult) app.querySelector<HTMLElement>("h1")?.focus();
    } else if (e instanceof UnknownLink) {
      showError(e.message, "This link was not recognised.", "Check that the whole link was copied, or ask the person to send it again.");
    } else if (e instanceof CardError) {
      const heading = /ML-DSA-65 signature verification failed/i.test(e.message)
        ? "Cryptographic verification failed — card rejected before decode."
        : CARD_HEADING;
      showError(e.message, heading, CARD_ADVICE);
    } else if (source.kind === "shc2") {
      showError(`Something unexpected went wrong while decoding it (${(e as Error).message}).`, CARD_HEADING, CARD_ADVICE);
    } else {
      showError((e as Error).message, "This Bundle could not be read.");
    }
    return;
  }

  // Pasted / dropped FHIR R4 Bundle: dispatch via FHIR-native resolvePlugins()!
  // Only run the cycle-log lifter (paste.ts) when the pasted Bundle matches cycle-log.
  if (source.kind === "json") {
    pastedText = source.text;
    current = null;
    const matched = resolvePlugins(rec.bundle);
    const top = matched[0];
    if (top && top.id === "cycle-log") {
      try {
        const P = await loadPaste();
        await P.openPasted(rec.bundle, {
          app, codec: codecModule, focus: focusResult, tail: sampleNav() + openForm(),
          draw: (w) => {
            activeState = {
              source,
              offlineBundle: w.bundle,
              offlineText: w.text,
              card: null,
              envelope: null,
              auth: { kind: "unsigned" },
              pasted: w.info,
              resolvedShlink: null,
              unboundShlinkResult: null,
              viewMode: "offline",
              activePluginId: "cycle-log",
              shlLoading: false,
              shlError: null,
            };
            renderActive(focusResult || !w.info.exact, null);
          },
          fail: (m) => showError(m, "This Bundle could not be shown."),
        });
      } catch (e) {
        current = null;
        console.error(e);
        showError(`Could not read this Bundle: ${(e as Error).message}`, "This Bundle could not be read.");
      }
      return;
    }

    // Any other FHIR R4/R5 Bundle (IPS, ECG, CGM, Vision, Dental, PGx, or generic): render directly!
    activeState = {
      source,
      offlineBundle: rec.bundle,
      offlineText: rec.text,
      card: null,
      envelope: null,
      auth: { kind: "unsigned" },
      resolvedShlink: null,
      unboundShlinkResult: null,
      viewMode: "offline",
      activePluginId: null,
      shlLoading: false,
      shlError: null,
    };
    renderActive(focusResult, null);
    return;
  }

  activeState = {
    source,
    offlineBundle: rec.bundle,
    offlineText: rec.text,
    shlink: rec.shlink,
    card: rec.card,
    envelope: rec.envelope,
    auth: rec.auth,
    resolvedShlink: null,
    unboundShlinkResult: null,
    viewMode: "offline",
    activePluginId: null,
    shlLoading: false,
    shlError: null,
  };
  renderActive(focusResult, restoreY);
}

/** Render the currently active record state (offline preview, SHLink-only pointer, or resolved remote Bundle). */
function renderActive(focusResult: boolean, restoreY: number | null) {
  if (!activeState) return;
  const state = activeState;
  detachDayPanel();
  document.body.classList.remove("has-day");

  try {
    current = null;
    const { source, card, shlink, resolvedShlink, viewMode, pasted } = state;
    const isRemote = viewMode === "remote" && Boolean(resolvedShlink?.primaryBundle);
    const activeBundle = isRemote ? resolvedShlink!.primaryBundle : state.offlineBundle;
    const activeText = isRemote ? resolvedShlink!.primaryText : state.offlineText;

    const codecName = source.kind === "shc2" && card
      ? card.codecName
      : source.kind === "sample"
        ? "cycle-log"
        : undefined;
    const codecId = source.kind === "shc2" && card ? card.codecId ?? undefined : undefined;
    const codecSha256 = source.kind === "shc2" && card ? card.codecSha256 : undefined;

    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const cardHtml = sampleCard
      ? cardSection(digitsToBytes(sampleCard.digits), sampleCard.bundleBytes, "")
      : source.kind === "shc2" && card
        ? cardSection(card.bytes, card.bundleBytes, source.digits.startsWith("b/") ? "link" : "qr")
        : "";
    if (!cardHtml) shownQr = null;

    const cardBytes = sampleCard ? sampleCard.cardBytes : source.kind === "shc2" && card ? card.cardBytes : undefined;
    const bundleBytes = new TextEncoder().encode(activeText).length;
    const activeDigits = source.kind === "shc2"
      ? (source.digits.startsWith("b/") && card ? bytesToDigits(card.bytes) : source.digits)
      : undefined;
    const nav = sampleNav(source.kind === "sample" ? source.name : undefined, codecName, activeDigits);
    const trustHtml = trustBannerHtml(state);
    const shlHtml = shlinkPanelHtml(state);

    // Case 1: SHLink-only 1A card (no offline Bundle yet)
    if (!activeBundle && shlink) {
      const label = card
        ? `Compact SHLink-only card of ${count.format(card.cardBytes)} bytes, decoded on this device by ${card.codecName} (${card.codecSha256.slice(0, 12)}…) in ${Math.max(1, Math.round(card.milliseconds))} ms`
        : "Embedded 1A SMART Health Link";
      const json = fhirJsonActions("fhir-json", 0, bundleBytes);
      const qrButton = shownQr ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog">Show QR code</button></p>` : "";
      const headerHtml = `<header class="top">
<p class="codec-head-tags"><span class="tag">1A SHLink-Only Card</span>${codecName ? `<span class="tag">${esc(codecName)}</span>` : ""}</p>
<h1 tabindex="-1">${esc(shlink.label ?? "Embedded SMART Health Link")}</h1>
<p class="meta">${esc(label)}</p>
<div class="rec-actions">${json}${qrButton}</div>
</header>`;
      app.classList.remove("opening");
      app.innerHTML = `<div class="rec">${headerHtml}${trustHtml}${shlHtml}<div class="after">${cardHtml}${nav}${openForm()}</div></div>${qrDialog()}`;
      if (cardHtml) {
        void bindShare(app, "copy-link", shownQr, [shlink.label ?? "SMART Health Cards Lab Link", "Open with a phone camera"], "shlink-card-qr.png");
      }
      bindFhirJson(app, "fhir-json", activeText, `${codecName ?? "shlink-card"}.json`);
      window.scrollTo(0, 0);
      if (restoreY != null) window.scrollTo(0, restoreY);
      else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
      return;
    }

    // Case 2: Render active FHIR Bundle via FHIR-native resolvePlugins()
    const title = source.kind === "sample" ? sampleTitle(source.name) : "";
    const label = isRemote
      ? `Full remote FHIR Bundle (${count.format(bundleBytes)} bytes) decrypted from embedded SMART Health Link${resolvedShlink?.verifiedShc ? ` & verified via ML-DSA-65 (${resolvedShlink.engine ?? "WASM"})` : ""}`
      : source.kind === "sample"
        ? `synthetic sample "${source.name}"${title ? `: ${title}` : ""}`
        : source.kind === "shc2" && card
          ? card.codecId != null
            ? `QR card of ${count.format(card.cardBytes)} bytes, decoded on this device by registered codec ${card.codecId} (${card.codecName}) in ${Math.max(1, Math.round(card.milliseconds))} ms`
            : `QR card of ${count.format(card.cardBytes)} bytes, decoded on this device by SHA-256 extension codec ${card.codecName} (${card.codecSha256.slice(0, 12)}…) in ${Math.max(1, Math.round(card.milliseconds))} ms`
          : pasted
            ? pasted.exact
              ? "pasted or dropped Bundle, carried exactly"
              : "pasted or dropped Bundle, reduced to what a card holds"
            : "pasted or dropped FHIR R4 Bundle, dispatched locally by FHIR-native plugin inspection";

    const matches = resolvePlugins(activeBundle, isRemote ? undefined : codecName);
    const chosen =
      (state.activePluginId ? matches.find((m) => m.id === state.activePluginId) : undefined) ??
      matches[0]!;
    state.activePluginId = chosen.id;

    const view = chosen.renderer({
      source,
      bundle: activeBundle,
      text: activeText,
      codecId,
      codecName: isRemote ? undefined : codecName,
      codecSha256: isRemote ? undefined : codecSha256,
      label,
      pasted: isRemote ? undefined : pasted,
      hasCard: !!cardHtml,
      cardBytes,
      bundleBytes,
      qrVersion: shownQr?.version ?? null,
    });

    const json = fhirJsonActions("fhir-json", (activeBundle.entry ?? []).length, bundleBytes);
    const qrButton = shownQr ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog">Show QR code</button></p>` : "";
    const tabsHtml = pluginTabsHtml(matches, chosen.id);
    const injectedAfterHeader = `${trustHtml}${shlHtml}${tabsHtml}`;
    const bodyHtml = view.html.includes("</header>")
      ? view.html.replace("</header>", `<div class="rec-actions">${json}${qrButton}</div></header>${injectedAfterHeader}`)
      : `${injectedAfterHeader}${view.html}`;

    app.classList.remove("opening");
    if (view.hasDayPanel) {
      app.innerHTML = `<div class="vw"><div class="rec">${bodyHtml}` +
        `<div class="after">${cardHtml}${nav}${openForm()}</div></div>` +
        `<aside id="day" class="daypanel" aria-label="One day" hidden></aside></div>${qrDialog()}`;
      document.body.classList.add("has-day");
    } else {
      app.innerHTML = `<div class="rec">${bodyHtml}` +
        `<div class="after">${cardHtml}${nav}${openForm()}</div></div>${qrDialog()}`;
      document.body.classList.remove("has-day");
    }

    if (cardHtml && view.shareCaption) {
      void bindShare(app, "copy-link", shownQr, [view.shareCaption.caption, "Open with a phone camera"], view.shareCaption.filename);
    }
    bindFhirJson(app, "fhir-json", activeText, view.downloadName);
    window.scrollTo(0, 0);
    view.onMount?.(app);
    if (restoreY != null) window.scrollTo(0, restoreY);
    else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
  } catch (e) {
    current = null;
    console.error(e);
    showError(`Could not display this Bundle: ${(e as Error).message}`, "This Bundle could not be shown.");
  }
}

/* ---------- Live Actions: SHLink Resolution & 1-Bit Tamper Demo ---------- */

async function handleFetchShlink() {
  if (!activeState?.shlink || activeState.shlLoading) return;
  const state = activeState;
  const passInput = document.getElementById("shl-passcode") as HTMLInputElement | null;
  const passcode = passInput?.value?.trim() || undefined;

  state.shlLoading = true;
  state.shlError = null;
  state.unboundShlinkResult = null;
  renderActive(false, null);

  try {
    const res = await resolveAndVerifyShlink(state.shlink!, {
      fetchFn: demoFetch,
      innerRawBody: state.envelope?.inner.rawBody ?? null,
      passcode,
    });
    if (res.shcResults.length > 0 && !res.verifiedShc) {
      const reason = res.shcResults.map((r) => r.reason).filter(Boolean).join("; ") || "SHC ML-DSA-65 verification failed";
      const unboundShc = res.shcResults.find((r) => r.bundle?.resourceType === "Bundle" && /shc2_sha256/.test(r.reason ?? ""));
      if (unboundShc) {
        state.unboundShlinkResult = {
          ...res,
          bundles: [unboundShc.bundle],
          primaryBundle: unboundShc.bundle,
          primaryText: JSON.stringify(unboundShc.bundle),
        };
      }
      state.shlError = reason;
      state.shlLoading = false;
      renderActive(false, null);
      return;
    }
    if (!res.primaryBundle) {
      state.shlError = "The SMART Health Link decrypted cleanly, but contained no FHIR Bundle.";
      state.shlLoading = false;
      renderActive(false, null);
      return;
    }
    state.resolvedShlink = res;
    state.viewMode = "remote";
    state.activePluginId = null; // re-score plugins on the resolved remote Bundle!
    state.shlLoading = false;
    state.shlError = null;
    renderActive(true, null);
  } catch (e) {
    state.shlError = (e as Error).message;
    state.shlLoading = false;
    renderActive(false, null);
  }
}

/**
 * Flips 1 bit inside the signed/hashed region AND updates the trailing 2-byte SHA-256 check,
 * proving that cryptographic ML-DSA-65 / Hash Bucket verification catches forgery (not just the 2-byte CRC).
 */
function handleTamperOneBit() {
  if (!activeState?.card || !activeState.envelope) return;
  const { card, envelope, source } = activeState;
  const tampered = card.bytes.slice();
  if (tampered.length < 16) return;

  if (envelope.auth.kind === "inline-sig") {
    // Flip 1 bit inside the 3,309-byte ML-DSA-65 signature (before inner rawBody)
    const sigPos = Math.max(8, tampered.length - 2 - envelope.inner.rawBody.length - 10);
    tampered[sigPos] ^= 0x01;
  } else if (envelope.auth.kind === "hash-bucket") {
    // Flip 1 bit in the 16-byte salt (at offset 4 + issLen)
    const issLen = tampered[3] ?? 1;
    const saltPos = Math.min(4 + issLen, tampered.length - 3);
    tampered[saltPos] ^= 0x01;
  } else {
    tampered[Math.floor(tampered.length / 2)] ^= 0x01;
  }

  // Recompute trailing 2-byte Layer-1 check so the forged card reaches ML-DSA-65 verification
  const body = tampered.subarray(0, tampered.length - 2);
  tampered.set(sha256Sync(body).subarray(0, 2), body.length);

  const isLink = source.kind === "shc2" && source.digits.startsWith("b/");
  location.hash = isLink ? toLinkText(tampered, "#").slice(1) : `${SCHEME}${bytesToDigits(tampered)}`;
}

/** Open the fit page in a new window and hand it the Bundle once it says it is ready (same origin only). */
function openInFit(href: string, text: string) {
  const w = window.open(href, "_blank");
  if (!w) { location.href = href; return; }
  const onMessage = (ev: MessageEvent) => {
    if (ev.source !== w || ev.origin !== location.origin || ev.data?.type !== "fit-ready") return;
    window.removeEventListener("message", onMessage);
    w.postMessage({ type: "fit-bundle", text }, location.origin);
  };
  window.addEventListener("message", onMessage);
}

/* ---------- Global Events ---------- */

window.addEventListener("hashchange", () => show(sourceFromLocation(location)));
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(drawCharts, 120); });
document.addEventListener("toggle", () => drawCharts(), true);

document.addEventListener("click", (ev) => {
  const t = ev.target as Element;

  if (t.closest("#shl-fetch")) {
    void handleFetchShlink();
    return;
  }
  if (t.closest("#shl-open-unbound") && activeState?.unboundShlinkResult) {
    activeState.resolvedShlink = activeState.unboundShlinkResult;
    activeState.unboundShlinkResult = null;
    activeState.shlError = null;
    activeState.viewMode = "remote";
    activeState.activePluginId = null;
    renderActive(true, null);
    return;
  }
  const modeBtn = t.closest<HTMLElement>("[data-shl-mode]");
  if (modeBtn && activeState) {
    const nextMode = modeBtn.dataset.shlMode === "remote" ? "remote" : "offline";
    if (activeState.viewMode !== nextMode) {
      activeState.viewMode = nextMode;
      activeState.activePluginId = null;
      renderActive(false, null);
    }
    return;
  }
  const tabBtn = t.closest<HTMLElement>("[data-plugin-tab]");
  if (tabBtn && activeState) {
    const nextId = tabBtn.dataset.pluginTab!;
    if (activeState.activePluginId !== nextId) {
      activeState.activePluginId = nextId;
      renderActive(false, null);
    }
    return;
  }
  if (t.closest("[data-tamper-card]")) {
    handleTamperOneBit();
    return;
  }
  if (t.closest("[data-history-back]")) {
    history.back();
    return;
  }

  const dp = t.closest<HTMLElement>("[data-dp]");
  if (dp) {
    const k = dp.dataset.dp;
    if (k === "close") unpin();
    else {
      const key = k === "prev" ? "ArrowLeft" : k === "next" ? "ArrowRight" : k === "prevcycle" ? "ArrowUp" : "ArrowDown";
      const n = stepKey(key);
      if (n != null && n !== pinnedDay()) pin(n);
    }
    return;
  }

  const jump = t.closest<HTMLAnchorElement>("a[data-jump]");
  if (jump) {
    const target = document.getElementById(jump.dataset.jump!);
    if (target) {
      ev.preventDefault();
      target.scrollIntoView({ block: "start" });
      const h = target.querySelector<HTMLElement>("h2") ?? target;
      h.setAttribute("tabindex", "-1");
      h.focus({ preventScroll: true });
    }
    return;
  }

  const hashAnchor = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (hashAnchor) {
    const frag = hashAnchor.getAttribute("href")!.slice(1);
    if (frag && !frag.startsWith(SCHEME) && !frag.startsWith("sample=")) {
      const target = document.getElementById(frag);
      if (target) {
        ev.preventDefault();
        target.scrollIntoView({ block: "start" });
        const h = target.querySelector<HTMLElement>("h2") ?? target;
        h.setAttribute("tabindex", "-1");
        h.focus({ preventScroll: true });
        return;
      }
    }
  }

  const fitLink = t.closest<HTMLAnchorElement>("a[data-fit-open]");
  if (fitLink && pastedText) { ev.preventDefault(); openInFit(fitLink.href, pastedText); return; }
  if (t.closest("[data-qr-open]")) { (document.getElementById("qr-big") as HTMLDialogElement | null)?.showModal(); return; }
  if (t.closest("[data-qr-close]")) { (document.getElementById("qr-big") as HTMLDialogElement | null)?.close(); return; }
  if (t instanceof HTMLDialogElement && t.id === "qr-big") { t.close(); return; }

  const a = t.closest<HTMLAnchorElement>('a[href^="#"]');
  if (a && current) history.replaceState({ ...(history.state ?? {}), y: Math.round(scrollY) }, "");

  if (t.closest("#show")) {
    const text = (document.getElementById("paste") as HTMLTextAreaElement).value.trim();
    const at = text.indexOf(SCHEME);
    if (at >= 0 && !text.startsWith("{")) { location.hash = SCHEME + text.slice(at + SCHEME.length).replace(/\s+/g, ""); return; }
    history.replaceState(null, "", location.pathname + location.search);
    show({ kind: "json", text }, true);
    return;
  }

  const hit = t.closest<HTMLElement>("[data-i]");
  if (hit && current && !hit.closest("#day")) pin(+hit.getAttribute("data-i")!, hit);
});

const canHover = matchMedia("(hover: hover)").matches;
document.addEventListener("mouseover", (ev) => {
  if (!canHover || !current) return;
  const t = ev.target as Element;
  if (t.closest("#day")) return;
  const hit = t.closest<HTMLElement>("[data-i]");
  if (hit) preview(+hit.getAttribute("data-i")!);
  else endPreview();
});

document.addEventListener("keydown", (ev) => {
  if (!current) return;
  const t = ev.target as HTMLElement;
  const onCell = !!t.closest?.("[data-i]") && !t.closest("#day");
  if (ev.key === "Escape" && isPinned()) { ev.preventDefault(); unpin(); return; }
  if ((ev.key === "Enter" || ev.key === " ") && onCell) { ev.preventDefault(); pin(+t.closest<HTMLElement>("[data-i]")!.getAttribute("data-i")!, t); return; }
  if (!isPinned() || (!onCell && !t.closest("#day"))) return;
  const n = stepKey(ev.key);
  if (n != null) { ev.preventDefault(); pin(n, onCell ? t : null); }
});

document.addEventListener("dragover", (ev) => ev.preventDefault());
document.addEventListener("drop", async (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer?.files?.[0];
  const text = f ? await f.text() : ev.dataTransfer?.getData("text/plain");
  if (text) { history.replaceState(null, "", location.pathname + location.search); show({ kind: "json", text }, true); }
});

show(sourceFromLocation(location));
