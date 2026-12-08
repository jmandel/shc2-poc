/**
 * Browser checks for the viewer (view/), one or more for each finding of the December 2026 review
 * (V1–V25) that a page can show. check-site.ts runs them:
 *
 *   import { run as reviewViewer } from "./review-viewer.ts";
 *   await reviewViewer({ p, base, check, out, shots });
 *
 * `p` is a cdp.ts Page; `base` the site URL ending in `/`. Every wait is bounded.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CYCLE_LOG_CS } from "../../codecs/cycle-log/vocab.ts";
import type { Page } from "./cdp.ts";
import { SAMPLES } from "../../codecs/cycle-log/sample.ts";
import { addDays, datedSpan, normalize } from "../../codecs/cycle-log/model-lib.ts";
import { REPEAT_DAYS, repeatsModel } from "../../web/site/shared/repeats-record.ts";
import { stringify, toBundle } from "../../codecs/cycle-log/to-bundle.ts";
import { pack } from "../../src/card.ts";
import { encodeCodec, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits } from "../../src/transport.ts";

type Check = (name: string, ok: boolean, detail?: string) => void;
export interface Ctx { p: Page; base: string; check: Check; out: string; shots: boolean }

const READY = "!!document.querySelector('#summary') && !!document.querySelector('#day .dp-body')";
const CYC = CYCLE_LOG_CS;
const CYCLE_LOG_WASM = new Uint8Array(readFileSync(join(import.meta.dir, "../../codecs/cycle-log/cycle-log.wasm")));
const CYCLE_LOG_SHA256 = await sha256(CYCLE_LOG_WASM);

/** A card of a model, as the viewer's samples are made (hash-addressed cycle-log codec). */
async function cardDigits(codec: WebAssembly.Module, model: any): Promise<string> {
  const enc = await encodeCodec(codec, normalize(model));
  return bytesToDigits(pack({ codec: { sha256: CYCLE_LOG_SHA256 }, input: enc.bytes }));
}

/** power-tracker reduced far down: explicit negatives, flow amounts, and most optional series omitted with `reduced: true`. */
function reducedModel() {
  const m = structuredClone(SAMPLES.find((s) => s.name === "power-tracker")!.model);
  return {
    reduced: true as const,
    patient: m.patient,
    source: m.source,
    bleeding: (m.bleeding ?? [])
      .filter((e) => e.value !== "no-bleeding" && e.value !== "flow-none")
      .map((e) => ({ date: e.date, value: "bleeding" as const })),
    bbt: m.bbt,
    pregnancyTest: m.pregnancyTest,
    intervals: m.intervals,
    progesteroneTest: m.progesteroneTest,
    ovulationTest: m.ovulationTest,
  };
}

export async function run({ p, base, check, out, shots }: Ctx): Promise<void> {
  const view = `${base}view/`;
  const open = async (hash: string, ready = READY) => { await p.goto("about:blank"); await p.goto(view + hash, ready, 30000); await Bun.sleep(150); };
  const text = () => p.ev<string>("document.querySelector('#app').innerText");
  const codec = await WebAssembly.compile(CYCLE_LOG_WASM);

  /* V3: no SVG attribute "undefined", "NaN" or "null", on any sample, with every chart drawn */
  await p.viewport(390, 16);
  const bad: string[] = [];
  for (const s of SAMPLES) {
    p.logs.length = 0;
    await open(`#sample=${s.name}`);
    await p.ev("document.querySelectorAll('#app details').forEach((d) => d.open = true)");
    await Bun.sleep(250);
    const found = await p.ev<string[]>(`[...document.querySelectorAll('#app svg, #app svg *')].flatMap((e) => [...e.attributes].filter((a) => /^(undefined|NaN|null)$/.test(a.value) || /NaN|undefined/.test(a.value)).map((a) => e.tagName + '[' + a.name + '=' + a.value + ']')).slice(0, 5)`);
    if (found.length || p.logs.length) bad.push(`${s.name}: ${[...found, ...p.logs].join(", ")}`);
  }
  check("viewer (V3): no SVG on any of the 14 sample pages has an attribute that is undefined, NaN or null, with every chart drawn", !bad.length, bad.join(" | "));

  /* V3, V17: power-tracker's fertility charts: the inferred state drawn as in the grid; no chart wider than its box */
  await open("#sample=power-tracker");
  await p.ev("document.querySelectorAll('#fertility details').forEach((d) => d.open = true)");
  await Bun.sleep(250);
  const fert = await p.ev<{ inferred: number; over: string[] }>(`(() => ({ inferred: document.querySelectorAll('#fertility svg rect[fill="#eef1f4"]').length,
    over: [...document.querySelectorAll('#app .chart')].map((c) => { const s = c.querySelector('svg'); if (!s) return null; const a = s.getBoundingClientRect(), b = c.getBoundingClientRect(), card = c.closest('section').getBoundingClientRect(); return a.right > b.right + 0.5 || a.right > card.right + 0.5 ? c.dataset.chart + ' ' + Math.round(a.right) + '>' + Math.round(Math.min(b.right, card.right)) : null; }).filter(Boolean) }))()`);
  check("viewer (V3): inferred no-bleeding days in the fertility flow rows are drawn with the grid's faint tint", fert.inferred > 0, `${fert.inferred} cells`);
  check("viewer (V17): every chart fits inside its box and its section at 390 px", !fert.over.length, fert.over.join(", "));

  /* V1: a reduced card opened from its link never says "not tracked", "not recorded" or "no entries at all" */
  const reduced = await cardDigits(codec, reducedModel());
  await open(`#shc2:/${reduced}`);
  const rt = await text();
  const panelText = await p.ev<string>("(() => { document.querySelector('.cal [data-i=\"100\"]').click(); return document.getElementById('day').innerText; })()");
  check("viewer (V1): a reduced card says nothing is 'not tracked', 'not recorded' or has 'no entries at all', in the page or the day panel",
    !/not tracked|not recorded|no entries at all|nothing recorded/i.test(rt + panelText) && /Not on this card: /.test(rt) && /may have been tracked and removed/.test(rt) && /Flow amount is not on this card/.test(rt),
    (rt.match(/.{0,60}(not tracked|not recorded|no entries at all|nothing recorded).{0,40}/i) ?? [""])[0]);
  if (shots) { await p.ev("document.querySelector('#recorded').scrollIntoView()"); await p.shot(`${out}/review-v1-reduced-recorded-390.png`, { viewport: true }); }

  /* V2: pasted FHIR Bundles render directly via FHIR-native plugin dispatch */
  const paste = async (json: string) => {
    await p.goto("about:blank");
    await p.goto(view, "!!document.querySelector('#paste')", 30000);
    p.logs.length = 0;
    await p.ev(`window.scrollTo(0, document.body.scrollHeight); document.getElementById('paste').value = ${JSON.stringify(json)}; document.getElementById('show').click()`);
    await p.waitFor("!!document.querySelector('#summary') || !!document.querySelector('header.top') || !!document.querySelector('[role=alert]')", 20000).catch(() => {});
    await Bun.sleep(200);
  };
  const minimal = stringify(toBundle(SAMPLES.find((s) => s.name === "minimal")!.model));
  await paste(minimal);
  const ex = await p.ev<{ summary: boolean; reduced: boolean; focus: string }>(`(() => ({
    summary: !!document.getElementById('summary'), reduced: !!document.getElementById('reduced-note'),
    focus: document.activeElement?.tagName ?? '' }))()`);
  check("viewer (V2): a pasted cycle-log FHIR Bundle renders directly without lifting, not marked reduced, and focuses H1",
    ex.summary && !ex.reduced && ex.focus === "H1" && !p.logs.length, `summary ${ex.summary} reduced ${ex.reduced} focus ${ex.focus} ${p.logs.join(" ")}`);

  /* repeats and disagreements (MODEL.md §8): a card made from site/shared/repeats-record.ts; each day lists every entry the card holds */
  {
    const m = normalize(repeatsModel());
    const enc = await encodeCodec(codec, m);
    const b = (await runCodec(codec, enc.bytes)).bundle;
    await open(`#shc2:/${bytesToDigits(pack({ codec: { sha256: CYCLE_LOG_SHA256 }, input: enc.bytes }))}`);
    const code = (r: any) => r.code?.coding?.[0]?.code ?? (r.resourceType === "MedicationStatement" ? "med" : "");
    const LABEL: Record<string, string> = { "menstrual-bleeding": "Bleeding", "72514-3": "Pain, 0–10", symptom: "Symptoms", "8310-5": "Basal temperature", med: "Medications", "85354-9": "Blood pressure" };
    const bad: string[] = [];
    const spanStart = datedSpan(m)!.start;
    for (const d of [REPEAT_DAYS.untimedDisagrees, REPEAT_DAYS.sameTime, REPEAT_DAYS.identical, REPEAT_DAYS.bbtTwice, REPEAT_DAYS.bbtDiffer]) {
      const date = addDays(spanStart, d);
      const want = new Map<string, number>();
      for (const e of b.entry) { const r = e.resource; const k = code(r); if (LABEL[k] && String(r.effectiveDateTime ?? "").startsWith(date)) want.set(LABEL[k]!, (want.get(LABEL[k]!) ?? 0) + 1); }
      await p.ev(`(() => { const c = document.querySelector('.cal [data-i="${d}"]'); c.scrollIntoView({ block: 'center' }); c.click(); })()`);
      await Bun.sleep(150);
      const got = await p.ev<Record<string, number>>(`Object.fromEntries([...document.querySelectorAll('#day dl.dp-rows > div')].map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').classList.contains('nr') ? 0 : (r.querySelectorAll('li').length || 1)]))`);
      for (const [label, n] of want) if (got[label] !== n && !(n > 1 && got[label] === 1 && (label === "Symptoms" || label === "Medications"))) bad.push(`${date} ${label}: ${got[label]} listed, ${n} in the card`);
      if (d === REPEAT_DAYS.untimedDisagrees) {
        const t = await p.ev<string>("document.getElementById('day').innerText");
        if (!/Entries for this day disagree/.test(t)) bad.push(`${date}: no disagreement said`);
        if (shots) await p.shot(`${out}/review-repeats-390.png`, { viewport: true });
      }
    }
    const cell = await p.ev<boolean>(`document.querySelector('.cal [data-i="${REPEAT_DAYS.untimedDisagrees}"]').classList.contains('disagree')`);
    check("viewer: a card whose entries repeat and disagree lists every entry of each day in the day panel, marks the disagreeing day and says so", !bad.length && cell, `${bad.join("; ")}${cell ? "" : "; cell not marked"}`);
  }

  /* the viewer's own code has no rules for data outside the contract */
  const appJs = await (await fetch(`${view}app.js`)).text();
  const qualifiers = ["not confirmed", "entries not shown", "Patient resources", "refer to someone other", "with status", "provisional", "amended", "deceased", "maiden", "verification"].filter((q) => appJs.includes(q));
  check("viewer (V2): no qualifier strings for pasted data are left in app.js", !qualifiers.length, qualifiers.join(", "));

  /* V8: a paste that fails: the error is in view and focused */
  await p.ev("document.getElementById('paste').scrollIntoView(); document.getElementById('paste').value = '{ not json'; document.getElementById('show').click()");
  await p.waitFor("!!document.querySelector('[role=alert]')", 10000).catch(() => {});
  const err = await p.ev<{ top: number; focus: boolean; t: string }>("(() => { const e = document.querySelector('[role=alert]'); const r = e.getBoundingClientRect(); return { top: Math.round(r.top), focus: document.activeElement === e, t: e.innerText }; })()");
  check("viewer (V8): a paste that cannot be read shows its error in view, focused", err.top >= 0 && err.top < 700 && err.focus && /could not be read/.test(err.t), `${err.top}px, focus ${err.focus}, "${err.t.slice(0, 60)}"`);

  /* V13: an unrecognised fragment, and a damaged card, each say so with advice */
  await p.goto("about:blank");
  await p.goto(`${view}#asdf`, "!!document.querySelector('[role=alert]')", 15000).catch(() => {});
  const unk = await p.ev<string>("document.querySelector('[role=alert]')?.innerText ?? ''");
  check("viewer (V13): an unrecognised fragment says the link was not recognised", /This link was not recognised/.test(unk) && /asdf/.test(unk), unk.slice(0, 120));
  await p.goto("about:blank");
  await p.goto(`${view}#shc2:/${reduced.slice(0, -3)}`, "!!document.querySelector('[role=alert]')", 15000).catch(() => {});
  const dmg = await p.ev<string>("document.querySelector('[role=alert]')?.innerText ?? ''");
  check("viewer (V13): a damaged card is 'This code or link could not be opened', with what to do", /This code or link could not be opened/.test(dmg) && /Ask the person to show the code again/.test(dmg), dmg.slice(0, 120));

  /* V4: power-tracker: the context at the end comes first in the Summary; the 58 days are not a cycle */
  await open("#sample=power-tracker");
  const v4 = await p.ev<{ order: boolean; ctx: string; sum: string }>(`(() => { const s = document.querySelector('#summary').innerText; return { order: s.indexOf('Context at the end of the record') >= 0 && s.indexOf('Context at the end of the record') < s.indexOf('FIGO'), ctx: document.querySelector('.end-context')?.innerText ?? '', sum: s }; })()`);
  check("viewer (V4): power-tracker's Summary opens with the context at the end of the record (pregnant from Nov 2, latest pregnancy test), before the FIGO findings",
    v4.order && /Pregnant, from Nov 2, 2026/.test(v4.ctx) && /positive, Nov 27, 2026/.test(v4.ctx), v4.ctx.replace(/\s+/g, " ").slice(0, 160));
  check("viewer (V4): the 58 days since the last period are not called a cycle, and the findings say what they cover",
    /are not a cycle length/.test(v4.sum) && !/58 days before the end of the window/.test(v4.sum) && /These findings cover the 10 counted cycles/.test(v4.sum));
  if (shots) await p.shot(`${out}/review-v4-power-tracker-top-390.png`, { viewport: true });

  /* V6: jump list, Show QR code, the code before Share */
  const v6 = await p.ev<{ links: string[]; missing: string[]; order: boolean }>(`(() => { const links = [...document.querySelectorAll('nav.jump a')].map((a) => a.dataset.jump);
    const card = document.querySelector('#card'); const qr = card.querySelector('.qr'), share = card.querySelector('#copy-link');
    return { links, missing: links.filter((id) => !document.getElementById(id)), order: !!qr && !!share && (qr.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING) > 0 && qr.nextElementSibling === share }; })()`);
  check("viewer (V6): the jump list names only sections that exist, ending with the QR code; the code comes before Share, with Share directly under it",
    v6.links.length >= 8 && !v6.missing.length && v6.links.at(-1) === "card" && v6.order, `${v6.links.join(",")} missing ${v6.missing.join(",")} order ${v6.order}`);
  const hashBefore = await p.ev<string>("location.hash");
  await p.ev("document.querySelector('nav.jump a[data-jump=\"meds\"]').click()");
  await Bun.sleep(150);
  const jumped = await p.ev<{ hash: string; top: number }>("({ hash: location.hash, top: Math.round(document.getElementById('meds').getBoundingClientRect().top) })");
  check("viewer (V6): a jump link scrolls to its section and leaves the record's link alone", jumped.hash === hashBefore && Math.abs(jumped.top) < 40, `${jumped.hash} top ${jumped.top}`);
  await p.ev("window.scrollTo(0, 0); document.querySelector('[data-qr-open]').click()");
  await Bun.sleep(150);
  const dlg = await p.ev<{ open: boolean; w: number; vw: number; h: number; vh: number }>("(() => { const d = document.getElementById('qr-big'); const s = d.querySelector('svg').getBoundingClientRect(); return { open: d.open, w: Math.round(s.width), vw: innerWidth, h: Math.round(s.bottom), vh: innerHeight }; })()");
  if (shots) await p.shot(`${out}/review-v6-qr-dialog-390.png`, { viewport: true });
  await p.ev("document.querySelector('[data-qr-close]').click()");
  check("viewer (V6): Show QR code brings the code up nearly the full width of the screen, all of it in view", dlg.open && dlg.w >= 0.85 * dlg.vw && dlg.h <= dlg.vh, `${dlg.w}px of ${dlg.vw}, bottom ${dlg.h} of ${dlg.vh}`);

  /* V5: vitals-follow-up lists its vital signs */
  await open("#sample=vitals-follow-up");
  const rec = await p.ev<string>("document.querySelector('#recorded').innerText");
  check("viewer (V5): vitals-follow-up's 'What was recorded' lists blood pressure, heart rate and weight", /Blood pressure[^\n]*\d+ days/i.test(rec) && /Heart rate[^\n]*\d+ days/i.test(rec) && /weight[^\n]*\d+ days/i.test(rec), rec.replace(/\s+/g, " ").slice(0, 200));

  /* V14: cells and the live region say the day's value */
  const v14 = await p.ev<{ group: string; cell: string; live: string }>(`(() => { const c = [...document.querySelectorAll('.cal [data-i]')].find((e) => e.classList.contains('f3') || e.classList.contains('f4') || e.classList.contains('fb')); c.click();
    return { group: document.querySelector('.cal').getAttribute('aria-label') ?? '', cell: c.getAttribute('aria-label') ?? '', live: document.getElementById('dp-live').textContent }; })()`);
  check("viewer (V14): the grid is a labelled group; a cell's name and the announcement include the day's bleeding", /Bleeding by day/.test(v14.group) && /: bleeding/.test(v14.cell) && /: bleeding/.test(v14.live), `${v14.cell} | ${v14.live.slice(0, 80)}`);

  /* V10: at large text on small phones, the sheet shows bleeding first; cycle buttons keep the cycle day; the day stays in view */
  for (const [w, f] of [[360, 21], [412, 21], [390, 16]] as const) {
    await p.viewport(w, f);
    await open("#sample=power-tracker");
    await p.ev("document.querySelector('.cal').scrollIntoView({ block: 'center' }); document.querySelector('.cal [data-i=\"120\"]').click()");
    await Bun.sleep(150);
    const s1 = await p.ev<{ first: string[]; cd: string; cellOk: boolean }>(`(() => { const d = document.getElementById('day'), r = d.getBoundingClientRect();
      const first = [...d.querySelectorAll('dl.dp-rows dt')].filter((dt) => dt.getBoundingClientRect().bottom <= r.bottom).map((dt) => dt.textContent + '=' + dt.nextElementSibling.textContent);
      const c = document.querySelector('.cal .sel-day').getBoundingClientRect();
      return { first, cd: d.querySelector('.dp-info')?.textContent ?? '', cellOk: c.top >= 0 && c.bottom <= r.top }; })()`);
    await p.ev("document.querySelector('[data-dp=nextcycle]').click()");
    await Bun.sleep(150);
    const s2 = await p.ev<{ cd: string; cellOk: boolean }>(`(() => { const d = document.getElementById('day'); const c = document.querySelector('.cal .sel-day').getBoundingClientRect(); const fixed = getComputedStyle(d).position === 'fixed'; return { cd: d.querySelector('.dp-info')?.textContent ?? '', cellOk: c.top >= 0 && c.bottom <= (fixed ? d.getBoundingClientRect().top : innerHeight) }; })()`);
    if (shots) await p.shot(`${out}/review-v10-daypanel-${w}-${f}.png`, { viewport: true });
    const day = (t: string) => /cycle day (\d+)/i.exec(t)?.[1];
    check(`viewer (V10): at ${w}px/${f}px the sheet's first rows are bleeding then flow, the next-cycle button keeps the cycle day, and the chosen day stays in view`,
      /^Bleeding=/.test(s1.first[0] ?? "") && /^Flow=/.test(s1.first[1] ?? "") && s1.first.length >= 3 && !!day(s1.cd) && day(s1.cd) === day(s2.cd) && s1.cellOk && s2.cellOk,
      `rows in view: ${s1.first.join("; ").slice(0, 120)} | ${s1.cd} → ${s2.cd} | cell ${s1.cellOk}/${s2.cellOk}`);
  }
  await p.viewport(390, 16);

  /* V21: the opened JSON tab is a page with a viewport, holding exactly the Bundle */
  await open("#sample=minimal");
  await p.ev("document.querySelector('#fhir-json [data-fhir-open]').click()");
  await p.waitFor("document.querySelector('#fhir-json').dataset.openedPage", 10000).catch(() => {});
  const pg = await p.ev<{ viewport: boolean; same: boolean }>(`(async () => { const html = await (await fetch(document.querySelector('#fhir-json').dataset.openedPage)).text();
    const doc = new DOMParser().parseFromString(html, 'text/html'); const pre = doc.querySelector('pre')?.textContent ?? '';
    const raw = await (await fetch(document.querySelector('#fhir-json').dataset.opened)).text();
    return { viewport: !!doc.querySelector('meta[name=viewport]'), same: JSON.stringify(JSON.parse(pre)) === JSON.stringify(JSON.parse(raw)) && !doc.querySelector('script') }; })()`);
  check("viewer (V21): Open the FHIR Bundle shows a page with a viewport whose text is the Bundle, with no script", pg.viewport && pg.same, JSON.stringify(pg));

  /* V24: Back returns to the record at the place it was left */
  await open("#sample=copper-iud");
  await p.ev("window.scrollTo(0, 1500)");
  await Bun.sleep(100);
  await p.ev("document.querySelector('nav.samples a[href=\"#sample=minimal\"]').click()");
  await p.waitFor("location.hash === '#sample=minimal' && !!document.querySelector('#summary')", 15000).catch(() => {});
  await Bun.sleep(200);
  await p.ev("history.back()");
  await p.waitFor("location.hash === '#sample=copper-iud' && !!document.querySelector('#summary')", 15000).catch(() => {});
  await Bun.sleep(300);
  const y = await p.ev<number>("Math.round(scrollY)");
  check("viewer (V24): Back to a record returns to where it was scrolled", Math.abs(y - 1500) <= 2, `scrollY ${y}`);
  const tap = await p.ev<number>("Math.round(Math.min(...[...document.querySelectorAll('nav.samples a')].map((a) => a.getBoundingClientRect().height)))");
  check("viewer (V24): the other-record links are at least 32 px tall", tap >= 32, `${tap}px`);

  /* V7 and X1: the opening state, before the script arrives, and with no script at all */
  await p.send("Network.setBlockedURLs", { urls: ["*app.js"] });
  await p.goto("about:blank");
  await p.goto(`${view}#shc2:/${reduced}`, "!!document.getElementById('opening-msg')", 10000).catch(() => {});
  await Bun.sleep(200);
  const v7 = await p.ev<{ msg: string; footer: number; vh: number }>("({ msg: document.getElementById('opening-msg')?.textContent ?? '', footer: Math.round(document.querySelector('footer')?.getBoundingClientRect().top ?? 0), vh: innerHeight })");
  if (shots) await p.shot(`${out}/review-v7-opening-390.png`, { viewport: true });
  await p.send("Network.setBlockedURLs", { urls: [] });
  check("viewer (V7): while a scanned link opens, the page says it is decoding on this device, and the footer is below the fold",
    /Opening a record from a QR code… decoding on this device/.test(v7.msg) && v7.footer >= v7.vh, `"${v7.msg}", footer at ${v7.footer} of ${v7.vh}`);
  const html = await (await fetch(view)).text();
  check("viewer (X1): the page has a <noscript> message saying it needs JavaScript", /<noscript>[\s\S]*needs JavaScript[\s\S]*<\/noscript>/.test(html));
  p.logs.length = 0;
}
