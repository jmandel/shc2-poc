// A scanning test. Each QR is a link back to this page followed by digits that fill the chosen QR
// version. The first three digits say which version and level the code was; the last eight are a
// checksum. If a phone's camera opens the link, this page checks that every digit arrived.

import { type QrCode, encodeQr, qrToSvg } from "../src/qr.ts";

type Level = "L" | "M";
const VERSIONS = [15, 20, 22, 25, 27, 30, 32, 35, 38, 40];
const app = document.getElementById("app")!;
const here = location.origin + location.pathname + "#";
const count = new Intl.NumberFormat("en-US");

function checksum(digits: string): string {
  let a = 7, b = 0;
  for (let i = 0; i < digits.length; i++) { a = (a * 31 + digits.charCodeAt(i) - 48 + 1) % 99999989; b = (b + a) % 99999989; }
  return String(b).padStart(8, "0");
}

function payload(version: number, level: Level, length: number): string {
  const head = String(version).padStart(2, "0") + (level === "L" ? "0" : "1");
  let seed = version * 7919 + (level === "L" ? 1 : 2), body = "";
  while (head.length + body.length + 8 < length) { seed = (seed * 1103515245 + 12345) % 2147483648; body += String(seed % 10); }
  return head + body + checksum(head + body);
}

function make(version: number, level: Level): { qr: QrCode; digits: string } {
  const fits = (n: number) => { try { return encodeQr([{ mode: "byte", data: here }, { mode: "numeric", data: "1".repeat(n) }], { ecLevel: level, minVersion: version, maxVersion: version }); } catch { return null; } };
  let lo = 12, hi = 7089;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (fits(mid)) lo = mid; else hi = mid - 1; }
  const digits = payload(version, level, lo);
  return { qr: encodeQr([{ mode: "byte", data: here }, { mode: "numeric", data: digits }], { ecLevel: level, minVersion: version, maxVersion: version }), digits };
}

interface Result { version: number; level: Level; ok: boolean; digits: number; at: string }
const KEY = "shc2-scan-test";
const results = (): Result[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]"); } catch { return []; } };
const save = (r: Result) => { try { localStorage.setItem(KEY, JSON.stringify([...results().filter((x) => !(x.version === r.version && x.level === r.level)), r])); } catch { /* private mode */ } };

function resultList(): string {
  const all = results().sort((a, b) => a.version - b.version || a.level.localeCompare(b.level));
  if (!all.length) return "";
  return `<h2>Scans received on this device</h2><ul class="results">${all.map((r) => `<li>Version ${r.version}, level ${r.level}: ${r.ok ? "✓ intact" : "✗ damaged"} (${count.format(r.digits)} digits)</li>`).join("")}</ul><p><button id="clear" type="button">Clear this list</button></p>`;
}

function showResult(digits: string) {
  const version = Number(digits.slice(0, 2)), level: Level = digits[2] === "1" ? "M" : "L";
  const wellFormed = /^\d{12,}$/.test(digits) && VERSIONS.includes(version);
  const expected = wellFormed ? make(version, level).digits : "";
  const complete = wellFormed && checksum(digits.slice(0, -8)) === digits.slice(-8) && expected === digits;
  if (wellFormed) save({ version, level, ok: complete, digits: digits.length, at: new Date().toISOString() });
  app.innerHTML = `<div class="pagehead"><h1>QR scan test: result</h1></div>` +
    (complete ? `<p class="verdict ok">✓ Version ${version}, level ${level}: all ${count.format(digits.length)} digits arrived intact.</p>`
      : `<p class="verdict bad">✗ The link arrived damaged or cut short${wellFormed ? ` (claimed Version ${version}, level ${level}; received ${count.format(digits.length)} digits, expected ${count.format(expected.length)})` : ""}.</p>`) +
    `<p>This page was opened by the scanned link. Nothing was sent anywhere: the digits are in the part of the address after “#”.</p>` +
    resultList() + `<p><a href="${location.pathname}">Back to the test codes</a></p>`;
  document.getElementById("clear")?.addEventListener("click", () => { localStorage.removeItem(KEY); showResult(digits); });
}

let version = 22, level: Level = "L", scale = 100;
function showCodes() {
  const { qr, digits } = make(version, level);
  const bytes = Math.floor((digits.length * 7) / 17);
  app.innerHTML = `<div class="pagehead"><h1>QR scan test</h1>
<p class="lede">Find out which QR versions a phone's camera reads.</p>
<p>Show a code on one screen and scan it with another phone's camera. If the phone opens the link, the page that appears says whether every digit arrived. Try larger versions until it stops working, and try shrinking the code to the size of a phone screen.</p></div>
<fieldset><legend>QR version</legend><div class="choices narrow">${VERSIONS.map((v) => `<label><input type="radio" name="v" value="${v}"${v === version ? " checked" : ""}> ${v}</label>`).join("")}</div></fieldset>
<fieldset><legend>Error correction</legend><div class="choices wide"><label><input type="radio" name="l" value="L"${level === "L" ? " checked" : ""}> L (most data)</label><label><input type="radio" name="l" value="M"${level === "M" ? " checked" : ""}> M</label></div></fieldset>
<label class="size">Displayed size: <span id="pct">${scale}</span>% of the available width <input id="scale" type="range" min="30" max="100" step="5" value="${scale}"></label>
<p class="caption"><b>Version ${version}, level ${level}</b>: ${qr.size} modules a side, ${count.format(digits.length)} digits, room for about ${count.format(bytes)} bytes of card after the link.</p>
<div class="qr" style="width:${scale}%" role="img" aria-label="Test QR code, Version ${version}, level ${level}">${qrToSvg(qr, { border: 4 })}</div>
<p class="note">For a fair test turn the showing screen's brightness up. On a phone, 100% is as large as the code can be.</p>` + resultList();
  for (const input of app.querySelectorAll<HTMLInputElement>("input[name=v]")) input.addEventListener("change", () => { version = Number(input.value); showCodes(); });
  for (const input of app.querySelectorAll<HTMLInputElement>("input[name=l]")) input.addEventListener("change", () => { level = input.value as Level; showCodes(); });
  const slider = document.getElementById("scale") as HTMLInputElement;
  slider.addEventListener("input", () => { scale = Number(slider.value); document.getElementById("pct")!.textContent = String(scale); (app.querySelector(".qr") as HTMLElement).style.width = `${scale}%`; });
  document.getElementById("clear")?.addEventListener("click", () => { localStorage.removeItem(KEY); showCodes(); });
}

function route() {
  const digits = decodeURIComponent(location.hash.replace(/^#/, ""));
  if (digits) showResult(digits); else showCodes();
}
addEventListener("hashchange", route);
route();
