/** main.ts — boot: loadBundle() -> transformBundle() -> analyse() -> render. */
import { analyse, type Analysis } from "./derive.ts";
import { CardError, lastCard, lastText, loadBundle, NoSource, SAMPLE_CARDS, SAMPLE_LIST, sourceFromLocation, type Source } from "./load.ts";
import { bindFhirJson, fhirJsonActions } from "../../site/shared/fhir-json.ts";
import { encodeQr, qrToSvg } from "../../src/qr.ts";
import { bytesToDigits, digitsToBytes, SCHEME, toLinkText } from "../../src/transport.ts";
import { bindShare, shareHtml } from "../../site/shared/share.ts";
import { fmtRange } from "./dates.ts";
import type { QrCode } from "../../src/qr.ts";
import { esc, renderRecord, type Chart } from "./render.ts";
import { attachDayPanel, detachDayPanel, endPreview, isPinned, pin, preview, remark, stepKey, unpin } from "./daypanel.ts";
import { transformBundle, type ViewModel } from "./transform.ts";

const app = document.getElementById("app")!;
let current: { vm: ViewModel; a: Analysis; charts: Chart[] } | null = null;

const count = new Intl.NumberFormat("en-US");
const sampleTitle = (name: string) => (SAMPLE_LIST.find((s) => s.name === name)?.title ?? "").replace(/^\(\w\)\s*/, "");

/** The site root, where a scanned link lands: this page lives one level down, at view/. A QR's text is
 *  the root's address, "#", the scheme and the digits; the root sends the browser on to this page. */
const siteRoot = () => new URL("../", location.href).href.replace(/#.*$/, "");

function sampleNav(active?: string): string {
  const links = SAMPLE_LIST.map((s) => s.name === active ? `<li><b aria-current="page">${esc(s.name)}</b></li>` : `<li><a href="#sample=${encodeURIComponent(s.name)}">${esc(s.name)}</a></li>`).join("");
  return `<nav class="samples" aria-labelledby="samples-h"><h2 id="samples-h">Other synthetic records</h2><ul class="inline">${links}</ul></nav>`;
}

/** The record as a single QR code whose text is a link to the site root with the card in the fragment. */
let shownQr: QrCode | null = null;
function cardSection(bytes: Uint8Array, bundleBytes: number, opened: "" | "qr" | "link"): string {
  const digits = bytesToDigits(bytes), cardBytes = bytes.length, fromCard = opened !== "";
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
    shareHtml("copy-link", toLinkText(bytes, siteRoot() + "#"), (text + digits).length) + `<p>${size}</p>` +
    `<div class="qr" role="img" aria-label="${esc(alt)}">${qrToSvg(qr, { border: 4 }).replace("<svg ", '<svg aria-hidden="true" ')}</div>` +
    `<p class="note">QR version ${qr.version}, ${qr.size} modules a side, error correction level L: ${zone}. The code is a link to this site followed by ${count.format(digits.length)} digits. A phone camera opens the page, which decodes the record on the device; the digits come after "#" in the link, so they are never sent to a server.</p>${open}</section>`;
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
  return `<div class="pagehead"><h1>Viewer</h1>
<p class="lede">Shows a FHIR Bundle of menstrual-cycle tracking the way a clinician would want to read it: cycles, bleeding, symptoms, fertility signs and medications over the year.</p>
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

function showError(msg: string, heading = "") {
  app.innerHTML = `<div class="pagehead"><h1>Menstrual cycle record</h1></div><div class="error" role="alert">${heading ? `<p><b>${esc(heading)}</b></p>` : ""}<p>${esc(msg)}</p></div>${sampleNav()}${openForm()}`;
}

async function show(source: Source) {
  detachDayPanel();
  document.body.classList.remove("has-day");
  let bundle: any;
  try {
    bundle = await loadBundle(source);
  } catch (e) {
    current = null;
    if (e instanceof NoSource) {
      app.innerHTML = landing();
    } else if (e instanceof CardError) showError(e.message, "This QR code could not be opened.");
    else if (source.kind === "shc2") showError(`Something unexpected went wrong while decoding it (${(e as Error).message}).`, "This QR code could not be opened.");
    else showError((e as Error).message);
    return;
  }
  try {
    const vm = transformBundle(bundle);
    const a = analyse(vm);
    const title = source.kind === "sample" ? sampleTitle(source.name) : "";
    const label = source.kind === "sample" ? `synthetic sample "${source.name}"${title ? `: ${title}` : ""}`
      : source.kind === "shc2" && lastCard ? `QR card of ${count.format(lastCard.cardBytes)} bytes, decoded on this device by registered codec ${lastCard.codecId} (${lastCard.codecName}) in ${Math.max(1, Math.round(lastCard.milliseconds))} ms`
      : "pasted or dropped Bundle";
    const { html, charts } = renderRecord(vm, a, label);
    current = { vm, a, charts };
    const sampleCard = source.kind === "sample" ? SAMPLE_CARDS.get(source.name) : undefined;
    const card = sampleCard ? cardSection(digitsToBytes(sampleCard.digits), sampleCard.bundleBytes, "")
      : source.kind === "shc2" && lastCard ? cardSection(lastCard.bytes, lastCard.bundleBytes, source.digits.startsWith("b/") ? "link" : "qr") : "";
    const text = lastText;
    const bytes = new TextEncoder().encode(text).length;
    const json = fhirJsonActions("fhir-json", vm.entryCount, bytes);
    // The record is the main column; the day panel docks beside it (a sheet on narrow screens); the
    // card, the other records and the paste box follow the record.
    app.innerHTML = `<div class="vw"><div class="rec">${html.replace("</header>", json + "</header>")}` +
      `<div class="after">${card}${sampleNav(source.kind === "sample" ? source.name : undefined)}${openForm()}</div></div>` +
      `<aside id="day" class="daypanel" aria-label="One day" hidden></aside></div>`;
    document.body.classList.add("has-day");
    // the shared picture's caption: the record's dates and how to open it, never a name or birth date
    if (card) void bindShare(app, "copy-link", shownQr, [`Cycle record, ${fmtRange(vm.window.start, vm.window.end)}`, "Open with a phone camera"]);
    bindFhirJson(app, "fhir-json", text, `cycle-year-${source.kind === "sample" ? source.name : source.kind === "shc2" ? "card" : "pasted"}.fhir.json`);
    window.scrollTo(0, 0);
    drawCharts();
    attachDayPanel(vm, a);
  } catch (e) {
    current = null;
    console.error(e);
    showError(`Could not display this Bundle: ${(e as Error).message}`);
  }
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
    else { const n = stepKey(k === "prev" ? "ArrowLeft" : "ArrowRight"); if (n != null) pin(n); }
    return;
  }
  if (t.closest("#show")) {
    const text = (document.getElementById("paste") as HTMLTextAreaElement).value.trim();
    const at = text.indexOf(SCHEME);
    if (at >= 0 && !text.startsWith("{")) { location.hash = SCHEME + text.slice(at + SCHEME.length).replace(/\s+/g, ""); return; }
    history.replaceState(null, "", location.pathname + location.search);
    show({ kind: "json", text });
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
  if (text) { history.replaceState(null, "", location.pathname + location.search); show({ kind: "json", text }); }
});

show(sourceFromLocation(location));
