// A scanning test. Each QR is a link back to this page followed by digits that fill the chosen QR
// version. The first ten digits say which version and level the code was and how large it was shown
// (percent of the available width, and width in CSS pixels); the last eight are a checksum. If a
// phone's camera opens the link, this page checks that every digit arrived, keeps the result on that
// phone, and can copy all its results as text for the tester to pass on. Nothing is sent anywhere.

import { type QrCode, encodeQr, qrToSvg } from "../src/qr.ts";
import {
  buildCanvasTransform,
  computeQrPhysicalLayout,
  computeSubpixelShift,
  drawQrToCanvas,
  resolveAvailPhysWidth,
} from "../web/core/qr-layout.ts";

type Level = "L" | "M";
const VERSIONS = [15, 20, 22, 25, 27, 30, 32, 35, 38, 40];
const app = document.getElementById("app")!;
const here = location.origin + location.pathname + "#";
const count = new Intl.NumberFormat("en-US");
const HEAD = 10; // version (2), level (1), shown at percent (3), shown width in CSS px (4)

function checksum(digits: string): string {
  let a = 7, b = 0;
  for (let i = 0; i < digits.length; i++) { a = (a * 31 + digits.charCodeAt(i) - 48 + 1) % 99999989; b = (b + a) % 99999989; }
  return String(b).padStart(8, "0");
}

interface Shown { scale: number; width: number }
function payload(version: number, level: Level, shown: Shown, length: number): string {
  const head = String(version).padStart(2, "0") + (level === "L" ? "0" : "1") + String(Math.min(999, shown.scale)).padStart(3, "0") + String(Math.min(9999, Math.round(shown.width))).padStart(4, "0");
  let seed = version * 7919 + (level === "L" ? 1 : 2), body = "";
  while (head.length + body.length + 8 < length) { seed = (seed * 1103515245 + 12345) % 2147483648; body += String(seed % 10); }
  return head + body + checksum(head + body);
}

/** How many digits fill each version and level after the link: found once, then reused. */
const fill = new Map<string, number>();
function digitsFor(version: number, level: Level): number {
  const key = `${version}${level}`;
  if (!fill.has(key)) {
    const fits = (n: number) => { try { return encodeQr([{ mode: "byte", data: here }, { mode: "numeric", data: "1".repeat(n) }], { ecLevel: level, minVersion: version, maxVersion: version }); } catch { return null; } };
    let lo = 12, hi = 7089;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(mid)) lo = mid; else hi = mid - 1; }
    fill.set(key, lo);
  }
  return fill.get(key)!;
}

function make(version: number, level: Level, shown: Shown): { qr: QrCode; digits: string } {
  const digits = payload(version, level, shown, digitsFor(version, level));
  return { qr: encodeQr([{ mode: "byte", data: here }, { mode: "numeric", data: digits }], { ecLevel: level, minVersion: version, maxVersion: version }), digits };
}

interface Result { version: number; level: Level; ok: boolean; digits: number; expected?: number; scale?: number; width?: number; modules?: number; at: string }
const KEY = "shc2-scan-test";
const results = (): Result[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; } };
const save = (r: Result) => { try { localStorage.setItem(KEY, JSON.stringify([...results().filter((x) => !(x.version === r.version && x.level === r.level)), r])); } catch { /* private mode */ } };
const sorted = () => results().sort((a, b) => a.version - b.version || a.level.localeCompare(b.level));

const shownText = (r: Result) => (r.width ? `; code shown ${count.format(r.width)} CSS px wide at ${r.scale}% of the width${r.modules ? `, ${(r.width / (r.modules + 8)).toFixed(1)} px per module` : ""}` : "");

/** The results on this device as plain text, for the tester to paste into a message or an issue. */
function resultsText(all: Result[] = sorted()): string {
  const lines = [
    "SMART Health Cards Lab QR scan test: results",
    `Page: ${location.origin + location.pathname}`,
    `Copied: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
    `Scanning device (user agent): ${navigator.userAgent}`,
    `Scanning device screen: ${screen.width}×${screen.height} CSS px, device pixel ratio ${Math.round(devicePixelRatio * 100) / 100}`,
    "",
    ...all.map((r) => `Version ${r.version}, level ${r.level}: ${r.ok ? "read intact" : "damaged"} (${count.format(r.digits)}${r.expected && !r.ok ? ` of ${count.format(r.expected)}` : ""} digits)${shownText(r)}; scanned ${r.at.slice(0, 16).replace("T", " ")} UTC`),
  ];
  const passed = all.filter((r) => r.ok).map((r) => `${r.version}-${r.level}`), failed = all.filter((r) => !r.ok).map((r) => `${r.version}-${r.level}`);
  lines.push("", `Read intact: ${passed.length ? passed.map((x) => `Version ${x}`).join(", ") : "none"}`, `Damaged: ${failed.length ? failed.map((x) => `Version ${x}`).join(", ") : "none"}`);
  return lines.join("\n");
}

function resultList(): string {
  const all = sorted();
  if (!all.length) return "";
  return `<h2>Scans received on this device</h2><ul class="results">${all.map((r) => `<li>Version ${r.version}, level ${r.level}: ${r.ok ? "✓ intact" : "✗ damaged"} (${count.format(r.digits)} digits)${r.width ? `<span class="note"> Shown ${count.format(r.width)} px wide, ${r.scale}% of the width.</span>` : ""}</li>`).join("")}</ul>
<p class="actions"><button id="copy-results" type="button" class="primary">Copy results as text</button><button id="clear" type="button">Clear this list</button></p>
<p class="note" id="copy-status" role="status"></p>
<p class="note">The text names this device's browser and screen, and each version and level with whether it arrived intact and how large the code was shown. Nothing is sent: paste it wherever you are reporting results.</p>
<textarea id="results-text" readonly rows="8" spellcheck="false" hidden></textarea>`;
}

function bindResults(again: () => void) {
  document.getElementById("clear")?.addEventListener("click", () => { localStorage.removeItem(KEY); again(); });
  document.getElementById("copy-results")?.addEventListener("click", async () => {
    const text = resultsText();
    const status = document.getElementById("copy-status")!;
    const box = document.getElementById("results-text") as HTMLTextAreaElement;
    box.value = text;
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = `Copied ${text.split("\n").length} lines.`;
      box.hidden = true;
    } catch {
      // no clipboard here: show the text, selected, to copy by hand
      box.hidden = false;
      box.focus(); box.select();
      status.textContent = "This browser did not allow copying. The text is below, selected: copy it from there.";
    }
  });
}

function showResult(digits: string) {
  const version = Number(digits.slice(0, 2)), level: Level = digits[2] === "1" ? "M" : "L";
  const shown = { scale: Number(digits.slice(3, 6)), width: Number(digits.slice(6, 10)) };
  const wellFormed = new RegExp(`^\\d{${HEAD + 8},}$`).test(digits) && VERSIONS.includes(version);
  const made = wellFormed ? make(version, level, shown) : null;
  const expected = made?.digits ?? "";
  const complete = wellFormed && checksum(digits.slice(0, -8)) === digits.slice(-8) && expected === digits;
  if (wellFormed) save({ version, level, ok: complete, digits: digits.length, expected: expected.length, ...(shown.width ? { scale: shown.scale, width: shown.width, modules: made!.qr.size } : {}), at: new Date().toISOString() });
  app.innerHTML = `<div class="pagehead"><h1>QR scan test: result</h1></div>` +
    (complete ? `<p class="verdict ok">✓ Version ${version}, level ${level}: all ${count.format(digits.length)} digits arrived intact.</p>`
      : `<p class="verdict bad">✗ The link arrived damaged or cut short${wellFormed ? ` (claimed Version ${version}, level ${level}; received ${count.format(digits.length)} digits, expected ${count.format(expected.length)})` : ""}.</p>`) +
    `<p>This page was opened by the scanned link. Nothing was sent anywhere: the digits are in the part of the address after “#”.</p>` +
    resultList() + `<p><a href="${location.pathname}">Back to the test codes</a></p>`;
  bindResults(() => showResult(digits));
}

let version = 22, level: Level = "L", scale = window.innerWidth >= 896 ? 80 : window.innerWidth >= 720 ? 55 : 100;
let teardownObservers: (() => void) | null = null;
let lastDrawKey = "";

function snapScanOrigin() {
  const qrBox = app.querySelector<HTMLElement>(".qr .qr-box");
  const canvas = qrBox?.querySelector<HTMLCanvasElement>("canvas");
  if (!qrBox || !canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const rect = qrBox.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const { shiftXCss, shiftYCss } = computeSubpixelShift({
    leftCss: rect.left,
    topCss: rect.top,
    dpr,
  });
  const nextTransform = buildCanvasTransform({ shiftXCss, shiftYCss, dpr });
  if (canvas.style.transform !== nextTransform) {
    canvas.style.transform = nextTransform;
  }
}

function showCodes() {
  teardownObservers?.();
  teardownObservers = null;
  lastDrawKey = "";

  app.innerHTML = `<div class="pagehead"><h1>QR scan test</h1>
<p class="lede">Find out which QR versions a phone's camera reads.</p>
<p>Show a code on one screen and scan it with another phone's camera. If the phone opens the link, the page that appears says whether every digit arrived, and keeps the result on that phone. Try larger versions until it stops working, and try shrinking the code to the size of a phone screen. The scanning phone can then copy all its results as text.</p></div>
<div class="scan-workbench">
<div class="scan-controls">
<fieldset><legend>QR version</legend><div class="choices narrow">${VERSIONS.map((v) => `<label><input type="radio" name="v" value="${v}"${v === version ? " checked" : ""}> ${v}</label>`).join("")}</div></fieldset>
<fieldset><legend>Error correction</legend><div class="choices wide"><label><input type="radio" name="l" value="L"${level === "L" ? " checked" : ""}> L (most data)</label><label><input type="radio" name="l" value="M"${level === "M" ? " checked" : ""}> M (more resilient)</label></div></fieldset>
<label class="size">Displayed size: <span id="pct">${scale}</span>% of the available width <input id="scale" type="range" min="30" max="100" step="5" value="${scale}"></label>
<p class="note">For a fair test, turn up the display screen's brightness. On a phone, 100% is as large as the code can be. Each QR code encodes its displayed size so the scan result reports it automatically.</p>
<p class="note">Compare your results against our <a href="../evidence/#scan-density">camera scan-density benchmarks</a>: Version 17–22 at level L is the comfortable phone-to-phone target, tapering around Version 30–33 at level L.</p>
</div>
<div class="scan-stage">
<div class="qr" style="width:${scale}%" role="img" aria-label="Test QR code, Version ${version}, level ${level}"></div>
<p class="caption" id="caption"></p>
</div>
</div>` + resultList();
  drawCode();

  const box = app.querySelector<HTMLElement>(".qr");
  let ro: ResizeObserver | null = null;
  if (box) {
    ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const dpr = window.devicePixelRatio || 1;
      const rectW = entry.contentRect.width > 0 ? entry.contentRect.width : box.getBoundingClientRect().width;
      const physW = resolveAvailPhysWidth(rectW, dpr, entry.devicePixelContentBoxSize?.[0]?.inlineSize);
      if (physW > 0) drawCode(physW);
    });
    try {
      ro.observe(box, { box: "device-pixel-content-box" });
    } catch {
      ro.observe(box);
    }
  }

  let mql: MediaQueryList | null = null;
  const onDprChange = () => {
    lastDrawKey = "";
    drawCode();
    watchDpr();
  };
  const watchDpr = () => {
    if (mql) mql.removeEventListener("change", onDprChange);
    const dpr = window.devicePixelRatio || 1;
    mql = window.matchMedia(`(resolution: ${dpr}dppx)`);
    mql.addEventListener("change", onDprChange, { once: true });
  };
  watchDpr();

  let rafSnap = 0;
  const onScroll = () => {
    if (rafSnap) return;
    rafSnap = requestAnimationFrame(() => {
      rafSnap = 0;
      snapScanOrigin();
    });
  };
  const onResize = () => drawCode();
  addEventListener("resize", onResize, { passive: true });
  addEventListener("scroll", onScroll, { passive: true });
  window.visualViewport?.addEventListener("resize", onResize, { passive: true });

  teardownObservers = () => {
    ro?.disconnect();
    if (mql) mql.removeEventListener("change", onDprChange);
    if (rafSnap) cancelAnimationFrame(rafSnap);
    removeEventListener("resize", onResize);
    removeEventListener("scroll", onScroll);
    window.visualViewport?.removeEventListener("resize", onResize);
  };

  for (const input of app.querySelectorAll<HTMLInputElement>("input[name=v]")) input.addEventListener("change", () => { version = Number(input.value); showCodes(); });
  for (const input of app.querySelectorAll<HTMLInputElement>("input[name=l]")) input.addEventListener("change", () => { level = input.value as Level; showCodes(); });
  const slider = document.getElementById("scale") as HTMLInputElement;
  slider.addEventListener("input", () => {
    scale = Number(slider.value);
    document.getElementById("pct")!.textContent = String(scale);
    (app.querySelector(".qr") as HTMLElement).style.width = `${scale}%`;
    drawCode();
  });
  slider.addEventListener("change", () => {
    lastDrawKey = "";
    drawCode();
  });
  bindResults(showCodes);
}

/** Draw the code snapped to the largest exact integer physical device pixel multiple that fits. */
function drawCode(availPhysOverride?: number) {
  const box = app.querySelector<HTMLElement>(".qr");
  if (!box) return;
  const dpr = window.devicePixelRatio || 1;
  const boxCssW = box.getBoundingClientRect().width;
  const availPhysW =
    availPhysOverride && availPhysOverride > 0
      ? availPhysOverride
      : Math.floor(boxCssW * dpr + 1e-6);
  if (availPhysW <= 0) return;

  const border = 4;
  const modules = 4 * version + 17;
  const layout = computeQrPhysicalLayout({ modules, border, availPhysW, dpr });
  const shownCssWidth = layout.isIntegerSnapped
    ? Math.round(layout.cssPx)
    : Math.max(1, Math.round(boxCssW));

  const drawKey = `${version}:${level}:${scale}:${shownCssWidth}:${layout.pxPerModule}:${layout.physicalPx}:${dpr}`;
  if (drawKey === lastDrawKey) {
    snapScanOrigin();
    return;
  }
  lastDrawKey = drawKey;

  const { qr, digits } = make(version, level, { scale, width: shownCssWidth });
  box.dataset.shownWidth = String(shownCssWidth);
  box.dataset.link = here + digits; // the code's text, for the site's checks

  const bytes = Math.floor((digits.length * 7) / 17);
  const captionEl = document.getElementById("caption")!;

  if (layout.isIntegerSnapped) {
    let qrBox = box.querySelector<HTMLElement>(".qr-box");
    let canvas = qrBox?.querySelector<HTMLCanvasElement>("canvas") ?? null;
    if (!qrBox || !canvas) {
      box.textContent = "";
      qrBox = document.createElement("span");
      qrBox.className = "qr-box";
      qrBox.style.position = "relative";
      qrBox.style.display = "block";
      qrBox.style.flex = "none";
      qrBox.style.overflow = "hidden";
      qrBox.style.contain = "layout";
      qrBox.style.background = "#fff";
      canvas = document.createElement("canvas");
      canvas.style.position = "absolute";
      canvas.style.left = "0";
      canvas.style.top = "0";
      canvas.style.boxSizing = "content-box";
      canvas.style.transformOrigin = "0 0";
      canvas.style.imageRendering = "pixelated";
      canvas.style.display = "block";
      canvas.style.background = "#fff";
      qrBox.appendChild(canvas);
      box.appendChild(qrBox);
    }
    qrBox.style.width = `${layout.cssPx}px`;
    qrBox.style.height = `${layout.cssPx}px`;
    drawQrToCanvas(canvas, qr, border, layout.pxPerModule);
    canvas.style.width = `${layout.physicalPx}px`;
    canvas.style.height = `${layout.physicalPx}px`;
    canvas.dataset.qrGrid = String(layout.gridModules);
    canvas.dataset.qrPxPerModule = String(layout.pxPerModule);
    canvas.dataset.qrPhysicalPx = String(layout.physicalPx);
    canvas.dataset.qrSnapped = "true";
    snapScanOrigin();

    captionEl.innerHTML = `<b>Version ${version}-${level}</b>: ${qr.size}×${qr.size} modules, ${count.format(digits.length)} digits (about ${count.format(bytes)} bytes of card data). Shown ${count.format(shownCssWidth)} CSS px wide (${count.format(layout.physicalPx)} device px · ${layout.pxPerModule}×${layout.pxPerModule} px/module).`;
  } else {
    box.innerHTML = qrToSvg(qr, { border }).replace(
      'shape-rendering="crispEdges"',
      `shape-rendering="auto" data-qr-grid="${layout.gridModules}" data-qr-snapped="false"`,
    );
    captionEl.innerHTML = `<b>Version ${version}-${level}</b>: ${qr.size}×${qr.size} modules, ${count.format(digits.length)} digits (about ${count.format(bytes)} bytes of card data). Shown ${count.format(shownCssWidth)} CSS px wide (${(shownCssWidth / layout.gridModules).toFixed(2)} CSS px/module).`;
  }
}

function route() {
  const digits = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (digits) {
    teardownObservers?.();
    teardownObservers = null;
    showResult(digits);
  } else {
    showCodes();
  }
}
addEventListener("hashchange", route);
route();
