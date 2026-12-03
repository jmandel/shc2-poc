#!/usr/bin/env bun
/**
 * Checks the whole built site (bun site/build.ts first), served as published under /shc2-poc/:
 *
 *   bun site/shared/scripts/check-site.ts <output dir> [sizes, default 390x16,320x24,1280x16] [--no-shots]
 *
 * 1. Links: every internal href and src in every built HTML page resolves to a file, and every
 *    fragment to an id on that page (fragments on the viewer, lab, explainer and scan test are their
 *    own routes and are not ids). Links the pages draw with script are checked the same way in the
 *    browser.
 * 2. Every page at every size in headless Chromium: no console errors, no failed or off-origin
 *    requests, no horizontal overflow and nothing past the right edge outside a scrolling box.
 *    Full-page screenshots go to the output directory.
 * 3. The root with "#sample=…" or "#shc2:/…" lands in the viewer with the record shown.
 * 4. The QR code on a viewer sample page scans (zbarimg) to a link that opens the same record.
 * 5. "Open the FHIR Bundle (JSON)" and "Download" give exactly the Bundle on the page, in the
 *    viewer (sample and card), the lab and the explainer, also when the new tab is blocked.
 * 6. The developer example runs and makes the same card as the codec does here.
 * 7. The calendar import: the sample calendar with its statements makes the card the codec makes
 *    here from importIcs, and the viewer opens it with the completeness statements.
 * 8. The link form (shc2:/b/…): it opens the same record as the digits, from the root and pasted;
 *    "Copy link" copies exactly that link in the viewer and the lab; malformed link text says why.
 * Fails fast: 30 s per page, 15 min overall.
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { launch } from "./cdp.ts";
import { serveSite, PREFIX } from "./serve.ts";
import { SAMPLES } from "../../../codecs/cycle-year/sample.ts";
import { normalize } from "../../../codecs/cycle-year/model.ts";
import { decodeCard, encodeModel, load } from "../../../codecs/cycle-year/codec-host.ts";
import { pack } from "../../../src/card.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toLinkText } from "../../../src/transport.ts";
import { EXAMPLE_MODEL } from "../../developers.ts";

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--") && !/^\d+x\d+/.test(a));
const sizes = (args.find((a) => /^\d+x\d+/.test(a)) ?? "390x16,320x24,1280x16").split(",").map((s) => s.split("x").map(Number) as [number, number]);
const shots = !args.includes("--no-shots");
if (!out) { console.error("usage: check-site.ts <output dir> [sizes] [--no-shots]"); process.exit(2); }
await Bun.$`mkdir -p ${out}`;
const overall = setTimeout(() => { console.error("OVERALL TIMEOUT"); process.exit(3); }, 15 * 60_000);

const dist = join(import.meta.dir, "../../dist");
if (!existsSync(join(dist, "index.html"))) { console.error("no site/dist: run bun site/build.ts first"); process.exit(2); }
const results: { name: string; ok: boolean; detail?: string }[] = [];
const check = (name: string, ok: boolean, detail?: string) => { results.push({ name, ok, detail }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? ` — ${detail}` : detail ? ` (${detail})` : ""}`); };

/* ---------------- 1. links in the built HTML ---------------- */
const htmlFiles: string[] = [];
(function walk(dir: string) {
  for (const n of readdirSync(join(dist, dir))) {
    const rel = dir ? `${dir}/${n}` : n;
    if (statSync(join(dist, rel)).isDirectory()) walk(rel); else if (n.endsWith(".html")) htmlFiles.push(rel);
  }
})("");
/** Pages whose fragment is a route for their script, not an element id. */
const ROUTED = new Set(["view/index.html", "lab/index.html", "explain/index.html", "scan-test/index.html", "index.html"]);
const idsOf = new Map<string, Set<string>>();
const ids = (file: string) => {
  if (!idsOf.has(file)) idsOf.set(file, new Set([...readFileSync(join(dist, file), "utf8").matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!)));
  return idsOf.get(file)!;
};
/** The problem with one link from a page (a site path such as "reference/design/index.html"), or null. */
function linkProblem(fromFile: string, href: string): string | null {
  if (/^(https?:|mailto:|data:|blob:|javascript:)/i.test(href)) return null;
  const decoded = href.replace(/&amp;/g, "&");
  const [pathPart, frag] = decoded.split("#") as [string, string | undefined];
  let target: string;
  if (pathPart === "") target = fromFile;
  else {
    const base = posix.dirname(fromFile);
    target = posix.normalize(posix.join(base === "." ? "" : base, pathPart.split("?")[0]!));
    if (target.startsWith("..")) return `leaves the site: ${href}`;
    target = target.replace(/\/$/, "");
    if (pathPart.endsWith("/") || target === ".") target = (target === "." ? "" : target + "/") + "index.html";
    if (!existsSync(join(dist, target)) || statSync(join(dist, target)).isDirectory()) return `no file for ${href}`;
  }
  if (frag && target.endsWith(".html") && !ROUTED.has(target) && !ids(target).has(decodeURIComponent(frag))) return `no id "${frag}" on ${target} (${href})`;
  if (frag && target === "index.html" && !/^(shc2:|sample=)/.test(frag) && !ids(target).has(frag)) return `no id "${frag}" on the home page`;
  return null;
}
let linkCount = 0;
const linkProblems: string[] = [];
for (const f of htmlFiles) {
  const html = readFileSync(join(dist, f), "utf8").replace(/<script[\s\S]*?<\/script>/g, "").replace(/<pre[\s\S]*?<\/pre>/g, "");
  for (const m of html.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
    if (m[0].includes("data-fhir-download") || m[1] === "#" && /data-fhir-download/.test(html)) continue;
    linkCount++;
    const p = linkProblem(f, m[1]!);
    if (p) linkProblems.push(`${f}: ${p}`);
  }
}
check(`links in the built pages (${linkCount} links, ${htmlFiles.length} pages)`, linkProblems.length === 0, linkProblems.slice(0, 12).join("; "));
check("the CodeSystem is at CodeSystem/cycle-year and CodeSystem/cycle-year.json", existsSync(join(dist, "CodeSystem/cycle-year")) && readFileSync(join(dist, "CodeSystem/cycle-year"), "utf8") === readFileSync(join(dist, "CodeSystem/cycle-year.json"), "utf8"));
const registry = JSON.parse(readFileSync(join(dist, "registry.json"), "utf8"));
{
  const schemaText = readFileSync(join(import.meta.dir, "../../../codecs/cycle-year/model.schema.json"), "utf8");
  const id = JSON.parse(schemaText).$id as string;
  const served = join(dist, id.replace("https://joshuamandel.com/shc2-poc/", ""));
  let parses = false;
  try { parses = JSON.parse(readFileSync(served, "utf8")).$id === id; } catch { /* reported below */ }
  check("the input-model schema is published at its $id path and parses", parses, served.replace(dist, ""));
  check("model.d.ts is published, with a text copy", existsSync(join(dist, "codecs/cycle-year/model.d.ts")) && existsSync(join(dist, "codecs/cycle-year/model.d.ts.txt")));
}
check("registry.json lists each module by id and by hash", registry.codecs.every((c: any) => existsSync(join(dist, c.module)) && existsSync(join(dist, c.moduleBySha256))));

/* ---------------- 2. every page at every size ---------------- */
const server = serveSite(0);
const base = `http://localhost:${server.port}${PREFIX}`;
const p = await launch(out);
const codec = await load();
const cards = new Map(SAMPLES.map((s) => {
  const e = encodeModel(codec, JSON.stringify(normalize(s.model)));
  const card = pack({ codec: { id: 1 }, input: e.bytes });
  return [s.name, { digits: bytesToDigits(card), text: decodeCard(codec, e.bytes).text }];
}));

const READY = `(document.body.dataset.ready || document.querySelector('#summary, .error, #samples, [role=alert]') || !document.querySelector('#app') || (document.querySelector('#app') && !/Loading/.test(document.querySelector('#app').textContent) && document.querySelector('#app').textContent.length > 50))`;
const pages = [
  "", "view/", ...SAMPLES.map((x) => `view/#sample=${x.name}`), `view/#shc2:/${cards.get("minimal")!.digits}`, "import/", "import/#sample", "lab/", "explain/", "scan-test/",
  "developers/", "developers/example/",
  ...htmlFiles.filter((f) => /^(reference|codecs)\//.test(f)).map((f) => f.replace(/index\.html$/, "")),
];
const LAYOUT = `(() => {
  const doc = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  const scrolls = (el) => { for (let a = el.parentElement; a; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || getComputedStyle(el).position === 'fixed') continue;
    if (r.right > innerWidth + 1 && !scrolls(el)) bad.push((el.id || el.className?.baseVal || el.className || el.tagName) + ' ' + Math.round(r.right));
  }
  return (doc > 0 ? 'document overflow ' + doc + 'px; ' : '') + [...new Set(bad)].slice(0, 5).join('; ');
})()`;
const domLinks = new Set<string>();
for (const [w, f] of sizes) {
  await p.viewport(w, f);
  for (const pg of pages) {
    p.logs.length = 0; p.requests.length = 0; p.failures.length = 0;
    await p.goto("about:blank");
    await p.goto(base + pg);
    try { await p.waitFor(READY, 30000); } catch { /* reported below */ }
    await Bun.sleep(pg.startsWith("explain") || pg.startsWith("lab") ? 600 : 250);
    await p.ev("document.querySelectorAll('details:not(.menu)').forEach(d => d.open = true)");
    await Bun.sleep(150);
    const layout = await p.ev<string>(LAYOUT);
    const offOrigin = p.requests.filter((u) => !u.startsWith(base) && !u.startsWith("data:") && !u.startsWith("blob:") && u !== "about:blank");
    const tag = `${(pg.replace(/#shc2:\/\d+/, "#card").replace(/[^a-z0-9]+/gi, "_") || "home").replace(/_$/, "")}-${w}-${f}`;
    check(`${pg.replace(/shc2:\/\d+/, "shc2:/…") || "(home)"} at ${w}px/${f}px`, !p.logs.length && !p.failures.length && !offOrigin.length && !layout,
      [p.logs.join(" | "), p.failures.join(" | "), offOrigin.join(" "), layout].filter(Boolean).join(" ; "));
    if (w === sizes[sizes.length - 1]![0]) {
      const hrefs = await p.ev<string[]>("[...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))");
      const fromFile = (pg.split("#")[0] || "") + "index.html";
      for (const h of hrefs) if (!h.startsWith("blob:") && h !== "#") { const prob = linkProblem(fromFile.replace(/^\//, ""), h); if (prob) domLinks.add(`${pg}: ${prob}`); }
    }
    if (shots) await p.shot(`${out}/${tag}.png`, { full: true });
  }
}
check("links drawn by the pages' scripts", domLinks.size === 0, [...domLinks].slice(0, 10).join("; "));

/* ---------------- 3. the root forwards scanned links to the viewer ---------------- */
await p.viewport(390, 16);
for (const [label, frag] of [["sample", "#sample=copper-iud"], ["card", `#shc2:/${cards.get("copper-iud")!.digits}`]] as const) {
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(base + frag);
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  const where = await p.ev<string>("location.pathname + location.hash.slice(0, 24)");
  const who = await p.ev<string>("document.querySelector('.who')?.textContent ?? ''");
  check(`root with a ${label} fragment lands in the viewer with the record`, where.startsWith(`${PREFIX}view/${frag.slice(0, 10)}`) && /Sam Rivera/.test(who) && !p.logs.length, `${where} | ${who.slice(0, 40)} ${p.logs.join(" ")}`);
}

/* ---------------- 4. the viewer's QR scans to a link that opens the record ---------------- */
// the record itself: everything in .rec but the card section, sample list and open form after it
const recordText = async () => (await p.ev<string>("[...document.querySelector('.rec').children].filter((c) => !c.classList.contains('after')).map((c) => c.innerText).join('\\n')")).replace(/Source:.*\n/g, "").slice(0, 4000);
for (const name of ["minimal", "copper-iud"]) {
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=${name}`, "!!document.querySelector('#card .qr svg')", 30000);
  await p.ev("document.querySelector('#card').scrollIntoView()");
  const png = `${out}/viewer-qr-${name}.png`;
  await p.shot(png, { selector: "#card .qr svg", scale: 3 });
  const scanned = Bun.spawnSync(["zbarimg", "-Sdisable", "-Sqrcode.enable", "--raw", "-q", png]).stdout.toString().trim();
  const expected = `${base}#shc2:/${cards.get(name)!.digits}`;
  check(`viewer QR for ${name} scans to the root link with its card`, scanned === expected, `${scanned.length} characters, expected ${expected.length}`);
  const fromSample = await recordText();
  await p.goto("about:blank");
  await p.goto(scanned);
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  check(`the scanned ${name} link opens the same record`, (await recordText()) === fromSample);
}

/* ---------------- 5. the FHIR Bundle actions ---------------- */
const fetchText = (url: string) => p.ev<string>(`fetch(${JSON.stringify(url)}).then(r => r.text())`);
async function jsonActions(label: string, url: string, ready: string, expected: string, scope = "") {
  await p.goto("about:blank");
  await p.goto(url, ready, 30000);
  await Bun.sleep(200);
  const sel = `${scope} #fhir-json`.trim();
  const t0 = Date.now();
  await p.ev(`document.querySelector(${JSON.stringify(sel + " [data-fhir-open]")}).click()`);
  await p.waitFor(`document.querySelector(${JSON.stringify(sel)}).dataset.opened`, 20000);
  const ms = Date.now() - t0;
  const opened = await fetchText(await p.ev<string>(`document.querySelector(${JSON.stringify(sel)}).dataset.opened`));
  await p.ev(`(() => { const a = document.querySelector(${JSON.stringify(sel + " [data-fhir-download]")}); a.addEventListener('click', e => e.preventDefault(), { once: true }); a.click(); })()`);
  const dl = await p.ev<string>(`document.querySelector(${JSON.stringify(sel + " [data-fhir-download]")}).href`);
  const downloaded = await fetchText(dl);
  const file = await p.ev<string>(`document.querySelector(${JSON.stringify(sel + " [data-fhir-download]")}).getAttribute('download')`);
  const sizeLine = await p.ev<string>(`document.querySelector(${JSON.stringify(sel + " .size")}).textContent`);
  const n = JSON.parse(expected).entry.length;
  const okSize = sizeLine.includes(`${n.toLocaleString("en-US")} entries, ${new TextEncoder().encode(expected).length.toLocaleString("en-US")} bytes`);
  check(`${label}: the opened JSON is the Bundle, pretty-printed; the download is it byte for byte`,
    JSON.stringify(JSON.parse(opened)) === JSON.stringify(JSON.parse(expected)) && opened.includes('\n  "resourceType": "Bundle"') && downloaded === expected && okSize && /\.fhir\.json$/.test(file),
    `opened in ${ms} ms, ${opened.length} characters; download ${downloaded.length} = ${expected.length}; file ${file}; "${sizeLine}"`);
  return ms;
}
// The browser keeps window.open working in headless mode; a blocked tab is simulated by window.open returning null.
await p.viewport(390, 16);
const ptMs = await jsonActions("viewer, power-tracker sample (about 1 MB)", `${base}view/#sample=power-tracker`, "!!document.querySelector('#summary')", cards.get("power-tracker")!.text);
check("viewer: opening the 1 MB Bundle does not hold the page up", ptMs < 5000, `${ptMs} ms`);
await jsonActions("viewer, copper-iud opened from its card", `${base}view/#shc2:/${cards.get("copper-iud")!.digits}`, "!!document.querySelector('#summary')", cards.get("copper-iud")!.text);
await jsonActions("lab, power-tracker", `${base}lab/#p=power-tracker`, "document.body.dataset.ready && document.querySelector('#fhir-json')", cards.get("power-tracker")!.text);
await jsonActions("explainer, copper-iud", `${base}explain/#p=copper-iud`, "document.body.dataset.ready", cards.get("copper-iud")!.text);
{
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=pcos`, "!!document.querySelector('#summary')", 30000);
  await p.ev("window.open = () => null; document.querySelector('#fhir-json [data-fhir-open]').click()");
  await p.waitFor("document.querySelector('.fhirjson-view pre')?.textContent.length > 100", 10000).catch(() => {});
  const text = await p.ev<string>("document.querySelector('.fhirjson-view pre')?.textContent ?? ''");
  const open = await p.ev<boolean>("document.querySelector('.fhirjson-view')?.open ?? false");
  check("viewer: with the new tab blocked, the JSON opens on the page", open && text.length > 100 && JSON.stringify(JSON.parse(text)) === cards.get("pcos")!.text);
  if (shots) await p.shot(`${out}/viewer-json-in-page-390.png`, {});
}

/* ---------------- 6. the developer example ---------------- */
{
  const e = encodeModel(codec, JSON.stringify(EXAMPLE_MODEL));
  const digits = bytesToDigits(pack({ codec: { id: 1 }, input: e.bytes }));
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}developers/example/`);
  await p.waitFor("document.body.dataset.ready", 20000).catch(() => {});
  const ex = await p.ev<any>("window.example ?? null");
  const entries = JSON.parse(decodeCard(codec, e.bytes).text).entry.length;
  check("developer example runs and makes the codec's card", !!ex && ex.digits === digits && ex.entries === entries && ex.firstEntry === "Patient" && !p.logs.length, JSON.stringify(ex)?.slice(0, 120) + " " + p.logs.join(" "));
}

/* ---------------- 6b. each example model, served, encodes to the card the site shows ---------------- */
{
  const bad: string[] = [];
  for (const sname of SAMPLES.map((x) => x.name)) {
    const text = await p.ev<string>(`fetch(${JSON.stringify(`${base}codecs/cycle-year/examples/${sname}.model.json`)}).then(r => r.ok ? r.text() : "")`).catch(() => "");
    const e = text ? encodeModel(codec, text) : null;
    const digits = e && e.status === 0 ? bytesToDigits(pack({ codec: { id: 1 }, input: e.bytes })) : "";
    const shown = await p.ev<string>(`fetch(${JSON.stringify(`${base}codecs/cycle-year/examples/${sname}.card.txt`)}).then(r => r.ok ? r.text() : "")`);
    if (!digits || digits !== cards.get(sname)!.digits || shown.trim() !== `shc2:/${digits}`) bad.push(sname);
  }
  check("every example model is served and encodes to the card the site shows", bad.length === 0, bad.join(", "));
}

/* ---------------- 6c. the explainer's byte map ---------------- */
{
  await p.viewport(390, 16);
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}explain/#p=copper-iud`, "document.body.dataset.ready", 30000);
  const e = encodeModel(codec, JSON.stringify(normalize(SAMPLES.find((x) => x.name === "copper-iud")!.model)));
  const cells = await p.ev<number>("document.querySelectorAll('#bm-map .bm-b').length");
  await p.ev("document.querySelector('#bm-map .bm-b[data-o=\"0\"]').focus()");
  for (let k = 0; k < 5; k++) await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }).then(() => p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }));
  const read = await p.ev<string>("document.getElementById('bm-read').textContent");
  await p.ev("document.activeElement.click()");
  const panelText = await p.ev<string>("document.getElementById('bm-panel').hidden ? '' : document.getElementById('bm-panel').textContent");
  await p.ev("document.querySelector('.bm-key[data-cat=\"bleeding\"]').click()");
  const linked = await p.ev<boolean>("document.getElementById('bm-map').classList.contains('hl') && document.querySelector('details.cat[data-cat=\"bleeding\"]').classList.contains('sel')");
  check("explain: the byte map has a cell per byte; arrow keys move, Enter pins the symbols, a category links both ways",
    cells === pack({ codec: { id: 1 }, input: e.bytes }).length && read.startsWith("Byte 5:") && panelText.startsWith("Byte 5") && linked && !p.logs.length, `${cells} cells; "${read.slice(0, 40)}"; panel ${panelText.length} chars; linked ${linked} ${p.logs.join(" ")}`);
}

/* ---------------- 7. the calendar import ---------------- */
{
  const { importIcs } = await import("../../../codecs/cycle-year/import-ics.ts");
  const { CALENDAR_YEAR_ICS } = await import("../../../codecs/cycle-year/calendar-sample.ts");
  const { model } = importIcs(CALENDAR_YEAR_ICS, { window: { start: "2026-01-01", days: 365 } });
  model.coverage = [
    { series: "bleeding", start: 0, end: 161, status: "complete" }, { series: "bleeding", start: 162, end: 238, status: "incomplete" },
    { series: "bleeding", start: 239, end: 364, status: "complete" },
  ];
  const e = encodeModel(codec, JSON.stringify(model));
  const expected = e.status === 0 ? bytesToDigits(pack({ codec: { id: 1 }, input: e.bytes })) : `(refused: ${e.text})`;
  await p.viewport(390, 16);
  p.logs.length = 0;
  await p.goto("about:blank");
  await p.goto(`${base}import/#sample`, "document.querySelector('#make')", 30000);
  await p.ev("document.getElementById('make').click()");
  await p.waitFor("document.getElementById('open')", 20000).catch(() => {});
  const href = await p.ev<string>("document.getElementById('open')?.getAttribute('href') ?? ''");
  check("import: the sample calendar with its statements makes the codec's card", href === `../view/#shc2:/${expected}` && !p.logs.length, `${href.slice(0, 60)}… ${p.logs.join(" ")}`);
  if (shots) await p.shot(`${out}/import-result-390.png`, { full: true });
  await p.ev("document.getElementById('open').click()");
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  const t = await p.ev<string>("document.querySelector('#summary')?.innerText ?? ''");
  check("import: the viewer opens the record with its logging statements", /bleeding complete Jan 1 – Jun 11, 2026/.test(t) && /incomplete/.test(t), t.slice(0, 160));
}

/* ---------------- 8. the link form ---------------- */
{
  await p.viewport(390, 16);
  const bytes = digitsToBytes(cards.get("copper-iud")!.digits);
  const link = toLinkText(bytes, base + "#");
  await p.goto("about:blank");
  await p.goto(`${base}view/#sample=copper-iud`, "!!document.querySelector('#summary')", 30000);
  const fromSample = await recordText();
  await p.goto("about:blank");
  await p.goto(link);
  await p.waitFor("location.pathname.endsWith('/view/') && !!document.querySelector('#summary')", 30000).catch(() => {});
  check("a link-form card at the root opens the same record as the digits", (await recordText()) === fromSample && /opened from a link/.test(await p.ev<string>("document.querySelector('#card').textContent")), `${link.length} characters`);
  // pasted into the viewer's box: the full link, then the bare text
  for (const [label, text] of [["full link", link], ["bare shc2:/b/ text", link.slice(link.indexOf("shc2:/"))]] as const) {
    await p.goto("about:blank");
    await p.goto(`${base}view/`, "!!document.querySelector('#paste')", 30000);
    await p.ev(`document.getElementById('paste').value = ${JSON.stringify(text)}; document.getElementById('show').click()`);
    await p.waitFor("!!document.querySelector('#summary')", 30000).catch(() => {});
    check(`pasting a card's ${label} into the viewer opens the record`, (await recordText()) === fromSample);
  }
  // Copy link: the clipboard gets exactly the link, which reads back to the card
  await p.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: new URL(base).origin });
  await p.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  for (const [label, url, ready] of [["viewer", `${base}view/#sample=copper-iud`, "!!document.querySelector('#copy-link')"], ["lab", `${base}lab/#p=copper-iud`, "document.body.dataset.ready && document.querySelector('#copy-link')"]] as const) {
    await p.goto("about:blank");
    await p.goto(url, ready, 30000);
    await p.ev("document.querySelector('#copy-link [data-copy]').click()");
    await p.waitFor("document.querySelector('#copy-link [data-copy-status]').textContent.length > 0", 5000).catch(() => {});
    const copied = await p.ev<string>("navigator.clipboard.readText().catch(e => 'ERROR ' + e.message)");
    const shown = await p.ev<string>("document.querySelector('#copy-link [data-copy-text]').value");
    let back = new Uint8Array();
    try { back = cardBytesFromText(copied); } catch { /* reported below */ }
    check(`${label}: Copy link copies the card's link, which reads back to the same card`, copied === link && shown === link && back.length === bytes.length && back.every((b, i) => b === bytes[i]), copied.slice(0, 80));
  }
  // a card cut short fails its check: the digits without their last 3, and the link form without its last 2 characters
  for (const [label, frag] of [["digits less 3", `#shc2:/${cards.get("copper-iud")!.digits.slice(0, -3)}`], ["link form less 2 characters", link.slice(link.indexOf("#"), -2)]] as const) {
    await p.goto("about:blank");
    await p.goto(`${base}view/${frag}`);
    await p.waitFor("!!document.querySelector('[role=alert]') || !!document.querySelector('#summary')", 15000).catch(() => {});
    const alert = await p.ev<string>("document.querySelector('[role=alert]')?.textContent ?? ''");
    const record = await p.ev<boolean>("!!document.querySelector('#summary')");
    check(`a card cut short (${label}) is refused with the plain message and no record`, /incomplete or was changed on the way/.test(alert) && !record, alert.slice(0, 120));
  }
  // malformed link text
  await p.goto("about:blank");
  await p.goto(`${base}view/#shc2:/b/AAAA$$$`);
  await p.waitFor("!!document.querySelector('[role=alert]')", 15000).catch(() => {});
  const msg = await p.ev<string>("document.querySelector('[role=alert]')?.textContent ?? ''");
  check("malformed link text says plainly what is wrong", /only letters, digits/.test(msg), msg.slice(0, 120));
  if (shots) { await p.goto("about:blank"); await p.goto(`${base}view/#sample=copper-iud`, "!!document.querySelector('#copy-link')", 30000); await p.ev("document.querySelector('#card').scrollIntoView()"); await p.shot(`${out}/viewer-copy-link-390.png`, {}); }
}

/* ---------------- 9. the day panel, used: pin a day and step 60 days across a cycle boundary ---------------- */
for (const [w, f] of sizes) {
  for (const name of ["power-tracker", "near-empty", "wellness-diary"]) {
    await p.viewport(w, f);
    p.logs.length = 0;
    await p.goto("about:blank");
    await p.goto(`${base}view/#sample=${name}`, "!!document.querySelector('#summary') && !!document.querySelector('#day .dp-body')", 30000);
    await Bun.sleep(300);
    // a start 30 days before the end of the first complete cycle (or day 100 when there is none)
    const day0 = await p.ev<number>(`(() => { const rows = [...document.querySelectorAll('ol.cycles .strip')]; const first = rows[0]?.querySelector('[data-i]'); const second = rows[1]?.querySelector('[data-i]'); if (first && second) return Math.max(0, +second.dataset.i - 30); return 100; })()`);
    await p.ev(`document.querySelector('.cal [data-i="${day0}"]').click()`);
    await Bun.sleep(150);
    const state = () => p.ev<{ box: string; y: number; cellOk: boolean; title: string }>(`(() => {
      const panel = document.getElementById('day'); const b = panel.getBoundingClientRect();
      const cell = document.querySelector('.cal .sel-day'); const c = cell ? cell.getBoundingClientRect() : null;
      const fixed = getComputedStyle(panel).position === 'fixed';
      const limit = fixed ? b.top : innerHeight;
      const cellOk = !!c && c.top >= 0 && c.bottom <= limit + 0.5 && (fixed || c.right <= b.left + 0.5);
      return { box: [b.left, b.top, b.width, b.height].map(Math.round).join(','), y: Math.round(scrollY), cellOk, title: document.getElementById('dp-title')?.textContent ?? '' };
    })()`);
    const first = await state();
    let stable = true, visible = first.cellOk, steps = 0;
    const titles = new Set<string>();
    for (let k = 0; k < 60; k++) {
      await p.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
      await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
      const s2 = await state();
      if (s2.box !== first.box || s2.y !== first.y) stable = false;
      if (!s2.cellOk) visible = false;
      titles.add(s2.title);
      steps++;
      if (k === 30 && shots) await p.shot(`${out}/daypanel-${name}-${w}-${f}.png`, { viewport: true });
    }
    check(`day panel: ${name} at ${w}px/${f}px keeps its box and the page still over 60 steps, the day stays visible`, stable && visible && titles.size === 60 && !p.logs.length,
      `box ${first.box}, scroll ${first.y}, stable ${stable}, visible ${visible}, ${titles.size} distinct days ${p.logs.join(" ")}`);
  }
}

clearTimeout(overall);
p.close();
server.stop(true);
for (const d of readdirSync(out)) if (/^p\d+$/.test(d)) rmSync(join(out, d), { recursive: true, force: true }); // the browser profile
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
