/**
 * Checks for the site-wide pages, from the December 2026 usability review: the home page, the
 * header and footer, the lab, the explainer, the scan test, For developers, the reference index,
 * the input model page, and the names the pages use (site/shared/terms.ts).
 *
 *   import { run } from "./review-site.ts";
 *   await run({ p, base, check, out, shots, dist });
 *
 * `p` is a page from cdp.ts, `base` the site's address as served (https://lab.smarthealth.cards/ or http://localhost:<port>/), `dist` the built
 * site. Uses one browser page, in turn; changes its viewport and script settings and restores them.
 *
 * TERMS_SKIP lists the pages left out of the retired-names check while their own fixes are pending;
 * empty it to check every page of site/dist.
 */
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "./cdp.ts";
import { PAGE_NAMES, RETIRED } from "../terms.ts";
import { MENU_AGENT_LINKS, MENU_SPEC_LINKS, SITE_LINKS } from "../../nav.ts";

export interface ReviewContext { p: Page; base: string; check: (name: string, ok: boolean, detail?: string) => void; out: string; shots: boolean; dist: string }

/** Pages (site paths) whose text is not checked for retired names yet. */
export const TERMS_SKIP: string[] = [];

const READY = `(document.body.dataset.ready || !document.querySelector('#app') || (document.querySelector('#app') && !/Loading/.test(document.querySelector('#app').textContent) && document.querySelector('#app').textContent.length > 50))`;

/** In the page: its text as shown and as read aloud, without code, scripts, or text quoted from a source file ([data-source]: the rendered documents, headings included, the schema and registry descriptions; their wording is changed at the source). */
const PAGE_TEXT = `(() => {
  const out = [document.title];
  const skip = (n) => n.closest && n.closest('script, style, pre, code, template, [data-source]');
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (!skip(n.parentElement)) out.push(n.textContent);
  for (const e of document.body.querySelectorAll('[aria-label], [title], [alt], [placeholder]')) if (!skip(e)) for (const a of ['aria-label', 'title', 'alt', 'placeholder']) if (e.hasAttribute(a)) out.push(e.getAttribute(a));
  for (const e of document.body.querySelectorAll('noscript')) if (!skip(e)) out.push(e.textContent);
  return out.join('\\n');
})()`;

function retiredIn(text: string): string[] {
  const hits: string[] = [];
  for (const r of RETIRED) {
    const re = new RegExp(r.pattern.source, r.pattern.flags.replace("g", "") + "g");
    for (const m of text.matchAll(re)) hits.push(`“${m[0]}” (use “${r.use}”) in “…${text.slice(Math.max(0, m.index! - 30), m.index! + m[0].length + 30).replace(/\s+/g, " ")}…”`);
  }
  return hits;
}

/** Every page of the built site, as a path under base: "", "lab/", "reference/design/", … */
export function sitePages(dist: string): string[] {
  const pages: string[] = [];
  (function walk(dir: string) {
    for (const n of readdirSync(join(dist, dir))) {
      const rel = dir ? `${dir}/${n}` : n;
      if (statSync(join(dist, rel)).isDirectory()) walk(rel);
      else if (n === "index.html") pages.push(rel.replace(/index\.html$/, ""));
    }
  })("");
  return pages.sort();
}

export async function run({ p, base, check, out, shots, dist }: ReviewContext): Promise<void> {
  const go = async (path: string, ready = READY, timeout = 30000) => {
    await p.goto("about:blank");
    await p.goto(base + path);
    try { await p.waitFor(ready, timeout); } catch { /* the checks below report what is missing */ }
    await Bun.sleep(250);
  };
  await p.viewport(390, 16);

  /* ---- names: no retired name on any page, and page names agree ---- */
  {
    const pages = sitePages(dist).filter((pg) => !TERMS_SKIP.some((s) => pg.startsWith(s)));
    // states drawn by script, besides each page as first opened
    const states = [...pages, "codecs/cycle-log/lab/#p=minimal", "codecs/cycle-log/explain/#p=own-vocabulary", "codecs/cycle-log/explain/#p=near-empty",
      ...SAMPLES.map((x) => `view/#sample=${x.name}`), "codecs/cycle-log/import/#sample", "codecs/cycle-log/fit/#sample:vitals-follow-up", "codecs/cycle-log/fit/#sample:own-vocabulary"];
    const bad: string[] = [];
    for (const pg of states) {
      await go(pg);
      const hits = retiredIn(await p.ev<string>(PAGE_TEXT));
      if (hits.length) bad.push(`${pg || "(home)"}: ${hits.slice(0, 3).join("; ")}${hits.length > 3 ? ` (+${hits.length - 3})` : ""}`);
    }
    check(`names: no retired name (site/shared/terms.ts) on ${states.length} page states${TERMS_SKIP.length ? `, not yet on ${TERMS_SKIP.join(", ")}` : ""}`, !bad.length, bad.slice(0, 5).join(" | "));

    // the bar, the page's h1 and the home page's links name each page the same way
    const names: string[] = [];
    for (const l of SITE_LINKS) {
      if (TERMS_SKIP.includes(l.href)) continue;
      await go(l.href);
      const x = await p.ev<{ current: string; h1: string }>(`({ current: document.querySelector('nav.sections a[aria-current=page]')?.textContent ?? '', h1: document.querySelector('main h1')?.textContent.trim() ?? '' })`);
      if (x.current !== l.label || x.h1 !== l.label) names.push(`${l.href}: bar “${x.current}”, h1 “${x.h1}”, expected “${l.label}”`);
    }
    await go("");
    const homeLinks = await p.ev<[string, string][]>(`[...document.querySelectorAll('#try dt > a')].map((a) => [a.getAttribute('href'), a.textContent])`);
    for (const l of SITE_LINKS) {
      const h = homeLinks.find(([href]) => href === l.href);
      if (!h || h[1] !== l.label) names.push(`home “What you can do here”: ${l.href} is ${h ? `“${h[1]}”` : "missing"}, expected “${l.label}”`);
    }
    check("names: the bar, each page's h1 and the home page's list use the same page name (site/shared/terms.ts PAGE_NAMES)", !names.length, names.join("; "));

    // where the sections show in the bar, they fit on one line alongside More; below 78.5rem they fold into Menu
    const rows: string[] = [];
    for (const [w, f] of [[1280, 16], [1279, 16], [1920, 16], [1680, 21], [1679, 21], [1280, 21]] as const) {
      await p.viewport(w, f);
      await go("");
      const x = await p.ev<{ shown: boolean; tops: number; menu: boolean; lblDesk: boolean; lblMob: boolean; overflow: boolean }>(`(() => {
        const lis = [...document.querySelectorAll('nav.sections li')];
        return {
          shown: lis.some((l) => l.getClientRects().length),
          tops: new Set(lis.filter((l) => l.getClientRects().length).map((l) => Math.round(l.getBoundingClientRect().top))).size,
          menu: !!document.querySelector('details.menu').getClientRects().length,
          lblDesk: !!document.querySelector('.menu-lbl-desk')?.getClientRects().length,
          lblMob: !!document.querySelector('.menu-lbl-mobile')?.getClientRects().length,
          overflow: document.querySelector('header.site').scrollWidth > innerWidth,
        };
      })()`);
      if (!x.menu || (x.shown && (x.tops !== 1 || !x.lblDesk || x.lblMob)) || (!x.shown && (x.lblDesk || !x.lblMob)) || x.overflow) rows.push(`${w}px/${f}px: ${JSON.stringify(x)}`);
    }
    await p.viewport(390, 16);
    check("header: the sections show on one line beside More on wide screens, or fold into Menu on narrow screens, with no overflow", !rows.length, rows.join("; "));

    await go("");
    const menu = await p.ev<string[]>(`[...document.querySelectorAll('details.menu a')].map((a) => a.textContent)`);
    const want = [PAGE_NAMES.home, ...SITE_LINKS.map((l) => l.label), ...MENU_SPEC_LINKS.map((l) => l.label), ...MENU_AGENT_LINKS.map((l) => l.label)];
    check("menu: lists Tools (Home + every section), Specs & Architecture, and Agents & Source (llms.txt, llms-full.txt, GitHub)", JSON.stringify(menu) === JSON.stringify(want), menu.join(", "));
  }

  /* ---- home ---- */
  {
    const sizes: [number, number][] = [[360, 16], [390, 16], [412, 16], [360, 21], [390, 21], [412, 21], [1280, 16]];
    const bad: string[] = [];
    for (const [w, f] of sizes) {
      await p.viewport(w, f);
      await go("");
      const x = await p.ev<any>(`(() => {
        const phone = matchMedia('(max-width: 40rem)').matches;
        const cmp = document.querySelector('.tablewrap.stacks'), cells = [...cmp.querySelectorAll('td')];
        const wraps = [...document.querySelectorAll('.tablewrap')].map((t) => { const first = t.querySelector('tr > :first-child'); return { cls: t.firstElementChild.className, over: t.scrollWidth > t.clientWidth + 1, sticky: first ? getComputedStyle(first).position : '', shadow: getComputedStyle(t).backgroundImage.includes('radial-gradient') }; });
        const q = document.querySelector('.hero-qr .qr').getBoundingClientRect(), c = document.querySelector('.hero-qr').getBoundingClientRect();
        return { phone, cmpOver: cmp.scrollWidth > cmp.clientWidth + 1, labelled: cells.every((td) => td.dataset.label && getComputedStyle(td, '::before').content.includes(td.dataset.label)), cmpBlock: getComputedStyle(cmp.querySelector('tr')).display,
          wraps, qrOff: Math.abs((q.left + q.right) / 2 - (c.left + c.right) / 2), qrFull: Math.abs(q.width - c.width) <= 1,
          buttons: document.querySelectorAll('.hero .actions .button').length, overflow: document.documentElement.scrollWidth > innerWidth };
      })()`);
      const where = `${w}px/${f}px`;
      if (x.phone && (x.cmpOver || x.cmpBlock !== "block" || !x.labelled)) bad.push(`${where}: the comparison is not stacked rows with each cell labelled (${JSON.stringify({ over: x.cmpOver, display: x.cmpBlock, labelled: x.labelled })})`);
      if (!x.phone && x.cmpBlock !== "table-row") bad.push(`${where}: the comparison should be a table on a wide screen`);
      for (const t of x.wraps) if (t.over && (t.sticky !== "sticky" || !t.shadow)) bad.push(`${where}: ${t.cls} scrolls sideways without a sticky first column and an edge shadow`);
      if (x.qrOff > 1 && !x.qrFull) bad.push(`${where}: the QR code is ${x.qrOff.toFixed(1)} px off the centre of its column`);
      if (x.buttons !== 1) bad.push(`${where}: ${x.buttons} buttons under the code, expected one`);
      if (x.overflow) bad.push(`${where}: the page scrolls sideways`);
      if (shots && ((w === 390 && f === 16) || (w === 412 && f === 21) || w === 1280)) {
        await p.shot(`${out}/review-home-${w}-${f}.png`, { full: true });
        await p.ev(`document.getElementById('why').scrollIntoView()`);
        await p.shot(`${out}/review-home-compare-${w}-${f}.png`, { selector: "#why" });
        await p.shot(`${out}/review-home-results-${w}-${f}.png`, { selector: "#results .tablewrap" });
      }
    }
    check("home: the comparison stacks into labelled rows on a phone and is a table on a wide screen; a table that scrolls sideways keeps its first column and shows an edge shadow; the QR code is centred; one button under it", !bad.length, bad.slice(0, 6).join(" | "));
    await p.viewport(390, 16);
    await go("");
    const t = await p.ev<{ note: string; text: string }>(`({ note: [...document.querySelectorAll('#results p.note')].map((e) => e.textContent).join(' '), text: document.querySelector('main').innerText })`);
    check("home: the DEFLATE note names the level the numbers use (9, at build time) and the browser's default (6) that the lab and the Design table use",
      /highest level, 9/.test(t.note) && /CompressionStream/.test(t.note) && /default, 6/.test(t.note), t.note.slice(0, 200));
    check("home: no record's QR version is stated twice in the results paragraph", !/needs? more than Version 30/.test(t.text));
  }

  /* ---- tables everywhere: a table that scrolls sideways keeps its first column and shows an edge shadow ---- */
  {
    await p.viewport(390, 16);
    const bad: string[] = [];
    for (const pg of ["developers/", "reference/", "codecs/", "reference/design/", "codecs/cycle-log/input-model/", "codecs/cycle-log/format/", "codecs/cycle-log/lab/", "codecs/cycle-log/explain/"]) {
      await go(pg);
      const wraps = await p.ev<{ over: boolean; sticky: string; shadow: boolean }[]>(`[...document.querySelectorAll('.tablewrap')].filter((t) => t.getClientRects().length).map((t) => ({ over: t.scrollWidth > t.clientWidth + 1, sticky: getComputedStyle(t.querySelector('tr > :first-child') || t).position, shadow: getComputedStyle(t).backgroundImage.includes('radial-gradient') }))`);
      const n = wraps.filter((t) => t.over && (t.sticky !== "sticky" || !t.shadow)).length;
      if (n) bad.push(`${pg}: ${n} of ${wraps.filter((t) => t.over).length}`);
    }
    check("tables at 390px: every table that scrolls sideways keeps its first column in place and shows a shadow at the edge with more", !bad.length, bad.join("; "));
  }

  /* ---- landmarks and headings ---- */
  {
    const bad: string[] = [];
    for (const pg of ["", "reference/", "reference/design/", "codecs/", "codecs/cycle-log/", "codecs/cycle-log/mapping/", "codecs/cycle-log/input-model/", "developers/", "codecs/cycle-log/lab/", "codecs/cycle-log/explain/", "scan-test/"]) {
      await go(pg);
      const dup = await p.ev<string>(`(() => { const m = new Map(); for (const e of document.querySelectorAll('[role=region], nav, aside, main, header, footer, form[aria-label], section[aria-label], section[aria-labelledby]')) { if (!e.getClientRects().length) continue; if ((e.tagName === 'HEADER' || e.tagName === 'FOOTER') && e.parentElement.closest('main, article, aside, nav, section')) continue; const role = e.getAttribute('role') || ({ NAV: 'navigation', ASIDE: 'complementary', MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo' })[e.tagName] || 'region'; const name = e.getAttribute('aria-label') || (e.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ').trim(); const k = role + ': ' + name; m.set(k, (m.get(k) || 0) + 1); } return [...m].filter(([, n]) => n > 1).map(([k, n]) => k + ' ×' + n).join('; '); })()`);
      if (dup) bad.push(`${pg || "(home)"}: ${dup}`);
    }
    check("landmarks: no two visible landmarks share a role and name (axe landmark-unique), on the home page, the reference, documents, the input model, developers, the lab, the explainer and the scan test", !bad.length, bad.join(" | "));
    await go("reference/");
    const echo = await p.ev<string[]>(`[...document.querySelectorAll('main h2')].filter((h) => { const a = h.nextElementSibling?.querySelector('a'); return a && a.textContent.trim() === h.textContent.trim(); }).map((h) => h.textContent)`);
    check("reference: no heading is followed directly by a link with the same words", !echo.length, echo.join(", "));
  }

  /* ---- contents lists on the long pages ---- */
  {
    const bad: string[] = [];
    for (const [pg, sel] of [["codecs/cycle-log/input-model/", "nav.toc"], ["codecs/cycle-log/explain/", "nav#contents"]] as const) {
      await go(pg);
      const x = await p.ev<{ links: number; missing: string[] }>(`(() => { const n = document.querySelector(${JSON.stringify(sel)}); if (!n || n.hidden) return { links: 0, missing: ['no contents list'] }; const a = [...n.querySelectorAll('a')]; return { links: a.length, missing: a.map((x) => x.getAttribute('href').slice(1)).filter((id) => !document.getElementById(id)) }; })()`);
      if (x.links < 5 || x.missing.length) bad.push(`${pg}: ${x.links} links, missing targets ${x.missing.join(", ")}`);
    }
    // the explainer's contents jump within the page and keep the record in the address
    await go("codecs/cycle-log/explain/#p=minimal&day=40");
    const jump = await p.ev<{ hash: string; top: number }>(`(async () => { const a = document.querySelectorAll('#contents a')[4]; a.click(); await new Promise((r) => setTimeout(r, 300)); return { hash: location.hash, top: Math.round(document.getElementById(a.getAttribute('href').slice(1)).getBoundingClientRect().top) }; })()`);
    if (!/p=minimal/.test(jump.hash) || Math.abs(jump.top) > 4) bad.push(`explain: a contents link left the address at ${jump.hash} and its section ${jump.top} px from the top`);
    check("contents: the input model page and the explainer have a contents list whose links all reach their sections; the explainer's keep the record in the address", !bad.length, bad.join("; "));
  }

  /* ---- the explainer's byte map: every run is labelled ---- */
  {
    const bad: string[] = [];
    for (const pg of ["codecs/cycle-log/explain/", "codecs/cycle-log/explain/#p=near-empty", "codecs/cycle-log/explain/#p=power-tracker"]) {
      await go(pg);
      const n = await p.ev<string[]>(`[...document.querySelectorAll('#bm-map .bm-run')].filter((r) => !r.querySelector('.bm-rl')?.textContent.trim()).map((r) => r.dataset.cat)`);
      if (n.length) bad.push(`${pg}: ${n.length} runs without a label (${[...new Set(n)].join(", ")})`);
    }
    check("explainer: every run of bytes in the byte map carries its category's name, short runs included", !bad.length, bad.join("; "));
    if (shots) { await p.viewport(390, 16); await go("codecs/cycle-log/explain/#p=copper-iud"); await p.shot(`${out}/review-explain-bytemap-390.png`, { selector: "#bm-map" }); await p.shot(`${out}/review-explain-head-390.png`, { selector: "#app > .pagehead" }); }
  }

  /* ---- the lab: no callout before the controls; plain words for the round trip ---- */
  {
    await p.viewport(390, 16);
    await go("codecs/cycle-log/lab/");
    const x = await p.ev<{ before: string; rt: string }>(`(() => { const c = document.getElementById('controls'); const before = [...document.querySelectorAll('#app .pagehead > *')].filter((e) => e.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING).map((e) => e.className).join(' '); return { before, rt: document.getElementById('roundtrip')?.textContent ?? '' }; })()`);
    check("lab: nothing but the heading, lede and one line comes before the controls; the round trip is said without function or file names",
      !/oov/.test(x.before) && !hasDevJargon(x.rt) && /byte for byte/.test(x.rt), `${x.before} | ${x.rt}`);
  }

  /* ---- without JavaScript ---- */
  {
    await p.send("Emulation.setScriptExecutionDisabled", { value: true });
    const bad: string[] = [];
    try {
      for (const pg of ["codecs/cycle-log/lab/", "codecs/cycle-log/explain/", "scan-test/", "developers/example/"]) {
        await p.goto("about:blank");
        await p.goto(base + pg);
        await Bun.sleep(400);
        const x = await p.ev<{ msg: string; loading: boolean }>(`({ msg: [...document.querySelectorAll('main .error')].filter((e) => e.getClientRects().length).map((e) => e.textContent).join(' '), loading: [...document.querySelectorAll('main p')].some((e) => e.getClientRects().length && /^(Loading…|Running…)$/.test(e.textContent.trim())) })`);
        if (!/JavaScript/.test(x.msg) || x.loading) bad.push(`${pg}: message “${x.msg.slice(0, 60)}”, a Loading line ${x.loading ? "still shown" : "hidden"}`);
        if (shots && pg === "codecs/cycle-log/lab/") await p.shot(`${out}/review-nojs-lab-390.png`, { viewport: true });
      }
    } finally { await p.send("Emulation.setScriptExecutionDisabled", { value: false }); }
    check("without JavaScript: the lab, the explainer, the scan test and the developer example say they need it, and no Loading line is left", !bad.length, bad.join("; "));
  }

  /* ---- the scan test: a scanned link, then Copy results as text ---- */
  {
    await p.viewport(390, 16);
    await go("scan-test/", "document.querySelector('.qr[data-link]')");
    const link = await p.ev<string>(`document.querySelector('.qr').dataset.link`);
    const width = await p.ev<number>(`Math.round(document.querySelector('.qr').getBoundingClientRect().width)`);
    await p.ev(`localStorage.removeItem('shc2-scan-test')`);
    const path = link.startsWith(base) ? link.slice(base.length) : new URL(link).pathname.replace(/^\/+/, "") + new URL(link).hash;
    const digits = path.slice(path.indexOf("#") + 1);
    // the intact link, then one cut short at another version
    await go(path, "document.querySelector('.verdict')");
    const ok = await p.ev<string>(`document.querySelector('.verdict').textContent`);
    await go(`scan-test/#${digits.replace(/^22/, "30").slice(0, -40)}`, "document.querySelector('.verdict')");
    await p.ev(`(() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } } }); })()`);
    await p.ev(`document.getElementById('copy-results').click()`);
    await p.waitFor("window.__copied", 3000).catch(() => {});
    const text = await p.ev<string>(`window.__copied ?? ''`);
    const ua = await p.ev<string>(`navigator.userAgent`);
    // a browser that refuses the clipboard: the text is shown, selected
    await p.ev(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } })`);
    await p.ev(`document.getElementById('copy-results').click()`);
    await Bun.sleep(200);
    const shown = await p.ev<{ visible: boolean; selected: number; same: boolean }>(`(() => { const b = document.getElementById('results-text'); return { visible: !b.hidden && b.getClientRects().length > 0, selected: b.selectionEnd - b.selectionStart, same: b.value.length > 0 }; })()`);
    check("scan test: a scanned link is read intact, and Copy results as text gives the device's user agent and screen, each version and level read intact or damaged, and the size the code was shown at",
      /intact/.test(ok) && text.includes(ua) && /Version 22, level L: read intact/.test(text) && /Version 30, level L: damaged/.test(text) && text.includes(`${width} CSS px wide at 100% of the width`) && /Read intact: Version 22-L/.test(text) && /Damaged: Version 30-L/.test(text),
      text.split("\n").filter((l) => !l.startsWith("Scanning device (user agent)")).join(" / ").slice(0, 400));
    check("scan test: where the clipboard is refused, the results text is shown and selected", shown.visible && shown.selected > 0 && shown.same, JSON.stringify(shown));
    if (shots) await p.shot(`${out}/review-scan-result-390.png`, { full: true });
    await p.ev(`localStorage.removeItem('shc2-scan-test')`);
  }

  /* ---- Save and Share name the picture ---- */
  {
    await go("view/#sample=copper-iud", "document.querySelector('[data-save]') && !document.querySelector('[data-save]').hidden", 30000);
    const name = await p.ev<string>(`(() => { let got = ''; const orig = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) got = this.download; else orig.call(this); }; document.querySelector('[data-save]').click(); HTMLAnchorElement.prototype.click = orig; return got; })()`);
    check("share: Save names the picture cycle-record-qr.png, or a per-record name when the page passes one", /^cycle-record(-[\w-]+)?-qr\.png$/.test(name), name);
  }

  /* ---- For developers: the sample runs as shown under Bun and Node ---- */
  {
    await go("developers/");
    const code = await p.ev<string[]>(`[...document.querySelectorAll('#encode pre code')].map((c) => c.textContent)`);
    const script = code.find((c) => c.includes("runCodec")) ?? "";
    const steps = code.find((c) => c.includes("curl ")) ?? "";
    const ok: string[] = [], bad: string[] = [];
    const dl = /curl -o (\S+) (\S+)/.exec(steps);
    if (!dl || !script.includes(`from "./${dl[1]}"`) || !dl[2]!.endsWith("lib/shc2.js")) bad.push("the page does not give a download step that saves the library under the name the script imports");
    else {
      // the page's own steps and script, against this server instead of the published site; the
      // runtimes run as separate processes while this one serves (spawnSync would block the server)
      const dir = join(out, "dev-sample");
      mkdirSync(dir, { recursive: true });
      const prod = /const SITE = "([^"]+)"/.exec(script)![1]!;
      writeFileSync(join(dir, "example.mjs"), script.replace(`const SITE = "${prod}"`, `const SITE = "${base}"`));
      writeFileSync(join(dir, dl[1]!), new Uint8Array(await (await fetch(dl[2]!.replace(prod, base))).arrayBuffer()));
      for (const runtime of ["bun", "node"]) {
        if (!Bun.which(runtime)) { ok.push(`${runtime}: not installed, not run`); continue; }
        const proc = Bun.spawn([runtime, "example.mjs"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
        const timer = setTimeout(() => proc.kill(), 30000);
        const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        clearTimeout(timer);
        const line = stdout.trim();
        if (code === 0 && /^card \d+ bytes, \d+ digits, QR Version \d+; read back: \d+ entries$/.test(line) && !stderr.trim()) ok.push(`${runtime}: ${line}`);
        else bad.push(`${runtime} exit ${code}: ${(stderr || line).trim().slice(0, 200)}`);
      }
    }
    check("developers: the sample states the download step and runs as shown under Bun and Node", !bad.length, [...ok, ...bad].join(" | "));
  }

  await p.viewport(390, 16);
}

/** Function and file names a newcomer should not need. */
function hasDevJargon(s: string): boolean {
  return /shc_decode|shc_encode|to-bundle\.ts|\.wasm/.test(s);
}
