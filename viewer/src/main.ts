/** main.ts — boot: loadBundle() -> transformBundle() -> analyse() -> render. A pasted Bundle goes through the lifter first (paste.ts, loaded on first use). */
import { sampleTitle as cleanTitle, TERMS } from "../../site/shared/terms.ts";
import { analyse, type Analysis } from "./derive.ts";
import { CardError, codecModule, lastCard, lastText, loadBundle, NoSource, SAMPLE_CARDS, SAMPLE_LIST, sourceFromLocation, UnknownLink, type Source } from "./load.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { encodeQr, qrToSvg } from "../../src/qr.ts";
import { bytesToDigits, digitsToBytes, SCHEME, toLinkText } from "../../src/transport.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { fmtRange } from "./dates.ts";
import type { QrCode } from "../../src/qr.ts";
import { esc, renderRecord, type Chart, type PastedInfo } from "./render.ts";
import { attachDayPanel, detachDayPanel, endPreview, isPinned, pin, pinnedDay, preview, remark, stepKey, unpin } from "./daypanel.ts";
import { transformBundle, type ViewModel } from "./transform.ts";

/** The paste path (the lifter and its report), loaded on the first paste or drop. */
type PasteModule = typeof import("./paste.ts");
let pasteModule: PasteModule | null = null;
const loadPaste = async () => (pasteModule ??= await import("./paste.ts"));
/** The text of the Bundle last pasted or dropped, kept in memory only: the fit page link hands it over. */
let pastedText = "";

const app = document.getElementById("app")!;
let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;

const count = new Intl.NumberFormat("en-US");
/** A sample's title in the site's words (site/shared/terms.ts). */
const sampleTitle = (name: string) => cleanTitle(SAMPLE_LIST.find((s) => s.name === name)?.title ?? "");

/** The site root, where a scanned link lands: this page lives one level down, at view/. A QR's text is
 *  the root's address, "#", the scheme and the digits; the root sends the browser on to this page. */
const siteRoot = () => new URL("../", location.href).href.replace(/#.*$/, "");

function sampleNav(active?: string): string {
  const links = SAMPLE_LIST.map((s) => s.name === active ? `<li><b aria-current="page">${esc(s.name)}</b></li>` : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`).join("");
  return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other sample records</h2><ul class="inline">${links}</ul></nav>`;
}

/** The record as a single QR code whose text is a link to the site root with the card in the fragment.
 *  The code comes first, the ways to send it directly under it. */
let shownQr: QrCode | null = null;
function cardSection(bytes: Uint8Array, bundleBytes: number, opened: "" | "qr" | "link"): string {
  const digits = bytesToDigits(bytes), cardBytes = bytes.length;
  const text = siteRoot() + "#" + SCHEME;
  let qr;
  try { qr = encodeQr([{ mode: "byte", data: text }, { mode: "numeric", data: digits }], { ecLevel: "L" }); } catch { qr = null; }
  shownQr = qr;
  const ratio = Math.round(bundleBytes / cardBytes);
  const size = `${count.format(cardBytes)} bytes as a card; ${count.format(bundleBytes)} bytes as FHIR JSON (${count.format(ratio)} times larger).`;
  if (!qr) return `<section class="cardqr" id="card"><h2>This record as a QR code</h2><p>${size} With the site's address in front, it is too large for any QR code.</p>` +
    shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), (text + digits).length) + `</section>`;
  const zone = qr.version <= 22 ? "within the size SMART Health Cards 1.x uses" : qr.version <= 25 ? "a little larger than SMART Health Cards 1.x allows; a phone reads it from a screen" : qr.version <= 30 ? "dense; read from a screen in an emulator test, not yet tried with a physical phone" : "very dense; larger than any code tested for live scanning";
  const open = opened === "qr" ? `<p>This page was opened from this code.</p>` : opened === "link" ? `<p>This page was opened from a link to this card; the code holds the same card as digits.</p>` : `<p><a href="../#${SCHEME}${digits}" id="open-card">Open this record from its card</a>: the page decodes the ${count.format(cardBytes)} bytes with a WebAssembly codec and shows the result.</p>`;
  const alt = `QR code, version ${qr.version}: a link to this site followed by this record as ${count.format(digits.length)} digits`;
  return `<section class="cardqr" id="card"><h2>This record as a QR code</h2>` +
    `<div class="qr" role="img" aria-label="${esc(alt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` +
    shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), (text + digits).length) + `<p>${size}</p>` +
    `<p class="note">QR version ${qr.version}, ${qr.size} modules a side, error correction level L: ${zone}. The code is a link to this site followed by ${count.format(digits.length)} digits. A phone camera opens the page, which decodes the record on the device; the digits come after "#" in the link, so they are never sent to a server.</p>${open}</section>`;
}

/** The QR code at the full width of the screen, opened from the header. */
function qrDialog(): string {
  if (!shownQr) return "";
  return `<dialog class="qr-big" id="qr-big" aria-labelledby="qr-big-h"><div class="qr-big-top"><h2 id="qr-big-h">This record as a QR code</h2><button type="button" class="small" data-qr-close>Close</button></div>
<div class="qr" role="img" aria-label="QR code, version ${shownQr.version}: a link to this site followed by this record">${qrToSvg(shownQr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>
<p class="note">Hold the phone's camera to this code. Version ${shownQr.version}; ${shownQr.size} modules a side.</p></dialog>`;
}

function openForm(): string {
  return `<section id="open"><h2>Open a Bundle</h2>
<p>Paste a FHIR Bundle (JSON) or a card's link or <code>${SCHEME}</code> text, or drop a .json file anywhere on this page. It is read in this browser only.</p>
<textarea id="paste" rows="5" spellcheck="false" aria-label="Bundle JSON, or a card's link"></textarea>
<p class="actions"><button type="button" id="show">Show</button></p>
<p>Keep your periods in a calendar? <a href="../import/">Import a calendar file (.ics)</a>.</p></section>`;
}

function landing(): string {
  const rows = SAMPLE_LIST.map((s) => {
    const c = SAMPLE_CARDS.get(s.name)!;
    return `<tr><th scope="row"><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></th><td>${esc(sampleTitle(s.name))}</td><td class="n">${count.format(c.cardBytes)}</td><td class="n">${count.format(c.bundleBytes)}</td></tr>`;
  }).join("");
  return `<div class="pagehead"><h1 tabindex="-1">Viewer</h1>
<p class="lede">Shows a FHIR Bundle of menstrual-cycle tracking the way a clinician would want to read it: cycles, bleeding, symptoms, fertility signs and medications over the tracking window.</p>
<p>It opens a record from a scanned QR code (the part of the link after <code>#${SCHEME}</code>), from one of the synthetic samples below, or from a Bundle you paste. Everything is decoded and drawn in this browser.</p></div>
<section id="samples"><h2>Synthetic sample records</h2>
<div class="tablewrap"><table><thead><tr><th>Record</th><th>What it is</th><th class="n">Card, bytes</th><th class="n">FHIR JSON, bytes</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="note">Each record page shows the record as a QR code and can reopen it from that code. Each record's input model, card and FHIR Bundle are also published as <a href="../reference/#sample-files">sample files</a>.</p></section>${openForm()}`;
}

function drawCharts() {
  if (!current) return;
  const fontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  for (const c of current.charts) {
    const el = app.querySelector<HTMLElement>(`[data-chart="${c.id}"]`);
    if (!el) continue;
    const w = Math.floor(el.clientWidth);
    if (w <= 0) continue; // inside a closed <details>; drawn when opened
    if (el.dataset.w === String(w)) continue;
    el.dataset.w = String(w);
    el.innerHTML = c.draw(w, fontPx);
  }
  remark();
}

/** An error in place of the record, scrolled to and focused so it is seen wherever the page was. */
function showError(msg: string, heading: string, advice = "") {
  app.innerHTML = `<div class="pagehead"><h1>Menstrual cycle record</h1></div><div class="error" role="alert" tabindex="-1" id="error"><p><b>${esc(heading)}</b></p><p>${esc(msg)}</p>${advice ? `<p>${esc(advice)}</p>` : ""}</div>${sampleNav()}${openForm()}`;
  const e = document.getElementById("error")!;
  window.scrollTo(0, 0);
  e.focus({ preventScroll: true });
}
const CARD_HEADING = "This code or link could not be opened.";
const CARD_ADVICE = "Ask the person to show the code again, or to send the link again.";

/** Scroll position kept with each history entry, so Back returns to where the reader was. */
const savedY = () => (history.state && typeof history.state.y === "number" ? history.state.y as number : null);

async function show(source: Source, focusResult = false) {
  pasteModule?.closePasted();
  detachDayPanel();
  document.body.classList.remove("has-day");
  const restoreY = savedY();
  let bundle: any;
  try {
    bundle = await loadBundle(source);
  } catch (e) {
    current = null;
    app.classList.remove("opening");
    if (e instanceof NoSource) {
      app.innerHTML = landing();
      if (focusResult) app.querySelector<HTMLElement>("h1")?.focus();
    } else if (e instanceof UnknownLink) showError(e.message, "This link was not recognised.", "Check that the whole link was copied, or ask the person to send it again.");
    else if (e instanceof CardError) showError(e.message, CARD_HEADING, CARD_ADVICE);
    else if (source.kind === "shc2") showError(`Something unexpected went wrong while decoding it (${(e as Error).message}).`, CARD_HEADING, CARD_ADVICE);
    else showError((e as Error).message, "This Bundle could not be read.");
    return;
  }
  if (source.kind === "json") {
    pastedText = source.text;
    current = null;
    try {
      const P = await loadPaste();
      await P.openPasted(bundle, {
        app, codec: codecModule, focus: focusResult, tail: sampleNav() + openForm(),
        draw: (w) => drawRecord(source, w.bundle, w.text, w.info, focusResult || !w.info.exact, null),
        fail: (m) => showError(m, "This Bundle could not be shown."),
      });
    } catch (e) {
      current = null;
      console.error(e);
      showError(`Could not read this Bundle: ${(e as Error).message}`, "This Bundle could not be read.");
    }
    return;
  }
  drawRecord(source, bundle, lastText, undefined, focusResult, restoreY);
}

/** Draw the record of a Bundle the codec wrote (a card's, a sample's, or a pasted Bundle's after the lifter). */
function drawRecord(source: Source, bundle: any, text: string, pasted: PastedInfo | undefined, focusResult: boolean, restoreY: number | null) {
  try {
    const vm = transformBundle(bundle);
    const a = analyse(vm);
    const title = source.kind === "sample" ? sampleTitle(source.name) : "";
    const label = source.kind === "sample" ? `synthetic sample "${source.name}"${title ? `: ${title}` : ""}`
      : source.kind === "shc2" && lastCard ? `QR card of ${count.format(lastCard.cardBytes)} bytes, decoded on this device by registered codec ${lastCard.codecId} (${lastCard.codecName}) in ${Math.max(1, Math.round(lastCard.milliseconds))} ms`
      : pasted?.exact ? "pasted or dropped Bundle, carried exactly" : "pasted or dropped Bundle, reduced to what a card holds";
    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const card = sampleCard ? cardSection(digitsToBytes(sampleCard.digits), sampleCard.bundleBytes, "")
      : source.kind === "shc2" && lastCard ? cardSection(lastCard.bytes, lastCard.bundleBytes, source.digits.startsWith("b/") ? "link" : "qr") : "";
    if (!card) shownQr = null;
    const cardBytes = sampleCard ? sampleCard.cardBytes : source.kind === "shc2" && lastCard ? lastCard.cardBytes : undefined;
    const bundleBytes = new TextEncoder().encode(text).length;
    const { html, charts } = renderRecord(vm, a, label, {
      origin: source.kind === "sample" ? "sample" : source.kind === "shc2" ? "card" : "pasted",
      pasted,
      hasCard: !!card,
      cardBytes,
      bundleBytes,
      qrVersion: shownQr?.version ?? null,
    });
    current = { vm, a, charts };
    const bytes = bundleBytes;
    // the Bundle drawn: a card's or sample's as the codec writes it; for a pasted Bundle, the codec's Bundle for the lifted record
    const json = fhirJsonActions("fhir-json", (bundle.entry ?? []).length, bytes);
    const qrButton = shownQr ? `<p class="qr-open"><button type="button" class="small" data-qr-open aria-haspopup="dialog">Show QR code</button></p>` : "";
    // The record is the main column; the day panel docks beside it (a sheet on narrow screens); the
    // card, the other records and the paste box follow the record.
    app.classList.remove("opening");
    app.innerHTML = `<div class="vw"><div class="rec">${html.replace("</header>", json + qrButton + "</header>")}` +
      `<div class="after">${card}${sampleNav(source.kind === "sample" ? source.name : undefined)}${openForm()}</div></div>` +
      `<aside id="day" class="daypanel" aria-label="One day" hidden></aside></div>${qrDialog()}`;
    document.body.classList.add("has-day");
    // the shared picture's caption: the record's dates and how to open it, never a name or birth date
    // the saved picture is named for the record's window, never for the person (X2)
    if (card) {
      const cap = vm.window.days > 0 ? `Cycle record, ${fmtRange(vm.window.start, vm.window.end)}` : "Cycle record";
      const file = vm.window.days > 0 ? `cycle-record-${vm.window.start}_${vm.window.end}-qr.png` : "cycle-record-qr.png";
      void bindShare(app, "copy-link", shownQr, [cap, "Open with a phone camera"], file);
    }
    bindFhirJson(app, "fhir-json", text, `cycle-log-${source.kind === "sample" ? source.name : source.kind === "shc2" ? "card" : "pasted"}.fhir.json`);
    window.scrollTo(0, 0);
    drawCharts();
    attachDayPanel(vm, a);
    if (restoreY != null) window.scrollTo(0, restoreY);
    else if (focusResult) app.querySelector<HTMLElement>("header.top h1")?.focus({ preventScroll: true });
  } catch (e) {
    current = null;
    console.error(e);
    showError(`Could not display this Bundle: ${(e as Error).message}`, "This Bundle could not be shown.");
  }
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

/* events */
window.addEventListener("hashchange", () => show(sourceFromLocation(location)));
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = window.setTimeout(drawCharts, 120); });
document.addEventListener("toggle", () => drawCharts(), true);
document.addEventListener("click", (ev) => {
  const t = ev.target as Element;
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
  // the jump list: scroll to the section without touching the fragment, which names the record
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
  // the fit page, with the same pasted Bundle: handed over by message to the window it opens, never stored or put in an address
  const fitLink = t.closest<HTMLAnchorElement>("a[data-fit-open]");
  if (fitLink && pastedText) { ev.preventDefault(); openInFit(fitLink.href, pastedText); return; }
  if (t.closest("[data-qr-open]")) { (document.getElementById("qr-big") as HTMLDialogElement | null)?.showModal(); return; }
  if (t.closest("[data-qr-close]")) { (document.getElementById("qr-big") as HTMLDialogElement | null)?.close(); return; }
  if (t instanceof HTMLDialogElement && t.id === "qr-big") { t.close(); return; } // a tap on the backdrop
  // before following a link to another record, keep this one's scroll position with its history entry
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
// Hover previews a day on devices with a pointer that hovers.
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

// The opening state (index.html) says what is happening until the record is drawn.
show(sourceFromLocation(location));
