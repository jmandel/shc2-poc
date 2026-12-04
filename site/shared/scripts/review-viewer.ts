/**
 * Browser checks for the viewer (view/), one or more for each finding of the December 2026 review
 * (V1–V25) that a page can show. check-site.ts runs them:
 *
 *   import { run as reviewViewer } from "./review-viewer.ts";
 *   await reviewViewer({ p, base, check, out, shots });
 *
 * `p` is a cdp.ts Page; `base` the site URL ending in /shc2-poc/. Every wait is bounded.
 */
import type { Page } from "./cdp.ts";
import { SAMPLES } from "../../../codecs/cycle-year/sample.ts";
import { normalize } from "../../../codecs/cycle-year/model.ts";
import { encodeModel, load } from "../../../codecs/cycle-year/codec-host.ts";
import { apply } from "../../../codecs/cycle-year/lift/plan.ts";
import { presentParts, type Step } from "../../../codecs/cycle-year/lift/steps.ts";
import { stringify, toBundle } from "../../../codecs/cycle-year/to-bundle.ts";
import { pack } from "../../../src/card.ts";
import { bytesToDigits } from "../../../src/transport.ts";

type Check = (name: string, ok: boolean, detail?: string) => void;
export interface Ctx { p: Page; base: string; check: Check; out: string; shots: boolean }

const READY = "!!document.querySelector('#summary') && !!document.querySelector('#day .dp-body')";
const CYC = "https://cycle.fhir.me/CodeSystem/cycle";

/** A card of a model, as the viewer's samples are made (registered codec 1). */
function cardDigits(codec: Awaited<ReturnType<typeof load>>, model: any): string {
  const enc = encodeModel(codec, JSON.stringify(normalize(model)));
  if (enc.status !== 0) throw new Error(`the codec refused the model: ${enc.text}`);
  return bytesToDigits(pack({ codec: { id: 1 }, input: enc.bytes }));
}

/** power-tracker reduced the way the fit page reduces it far down its frontier. */
function reducedModel() {
  const m = SAMPLES.find((s) => s.name === "power-tracker")!.model;
  const keep = new Set(["bleeding", "bbt", "pregnancyTest", "intervals", "progesteroneTest", "ovulationTest"]);
  const steps: Step[] = [{ kind: "flow", scope: "bleeding" }, { kind: "negatives", scope: "bleeding" },
    ...presentParts(m).filter((p) => !keep.has(p)).map((p) => ({ kind: "omit", scope: p }) as Step), { kind: "grid", scope: "bbt", param: 10 }];
  return apply(m, steps);
}

/** A Bundle like one a person might paste: a retracted bleeding entry among real ones, a preliminary one, a fact about someone else. */
function pastedBundle(): string {
  const subject = { reference: "urn:uuid:p" };
  const bleed = (date: string, status = "final", subj: any = subject) => ({ resource: { resourceType: "Observation", status, subject: subj, code: { coding: [{ system: CYC, code: "menstrual-bleeding" }] }, effectiveDateTime: date, valueBoolean: true } });
  return JSON.stringify({ resourceType: "Bundle", type: "collection", entry: [
    { fullUrl: "urn:uuid:p", resource: { resourceType: "Patient", name: [{ text: "Pat Example" }] } },
    ...["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-29", "2026-03-30", "2026-03-31"].map((d) => bleed(d)),
    bleed("2026-03-10", "entered-in-error"), bleed("2026-03-12", "preliminary"), bleed("2026-03-20", "final", { reference: "Patient/someone-else" }),
  ] });
}

export async function run({ p, base, check, out, shots }: Ctx): Promise<void> {
  const view = `${base}view/`;
  const open = async (hash: string, ready = READY) => { await p.goto("about:blank"); await p.goto(view + hash, ready, 30000); await Bun.sleep(150); };
  const text = () => p.ev<string>("document.querySelector('#app').innerText");
  const codec = await load();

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
  const reduced = cardDigits(codec, reducedModel());
  await open(`#shc2:/${reduced}`);
  const rt = await text();
  const panelText = await p.ev<string>("(() => { document.querySelector('.cal [data-i=\"100\"]').click(); return document.getElementById('day').innerText; })()");
  check("viewer (V1): a reduced card says nothing is 'not tracked', 'not recorded' or has 'no entries at all', in the page or the day panel",
    !/not tracked|not recorded|no entries at all|nothing recorded/i.test(rt + panelText) && /Not on this card: /.test(rt) && /may have been tracked and removed/.test(rt) && /Flow amount is not on this card/.test(rt),
    (rt.match(/.{0,60}(not tracked|not recorded|no entries at all|nothing recorded).{0,40}/i) ?? [""])[0]);
  if (shots) { await p.ev("document.querySelector('#recorded').scrollIntoView()"); await p.shot(`${out}/review-v1-reduced-recorded-390.png`, { viewport: true }); }

  /* V2: a pasted Bundle with retracted, preliminary and other-subject entries */
  await p.goto("about:blank");
  await p.goto(view, "!!document.querySelector('#paste')", 30000);
  await p.ev(`window.scrollTo(0, document.body.scrollHeight); document.getElementById('paste').value = ${JSON.stringify(pastedBundle())}; document.getElementById('show').click()`);
  await p.waitFor("!!document.querySelector('#summary')", 15000).catch(() => {});
  await Bun.sleep(150);
  const v2 = await p.ev<{ aside: string; mar10: string; spot: boolean; y: number; focus: string }>(`(() => ({
    aside: document.querySelector('#set-aside')?.innerText ?? '',
    mar10: [...document.querySelectorAll('.cal [data-i]')].map((c) => c.getAttribute('aria-label')).find((l) => l.startsWith('Mar 10, 2026')) ?? '',
    spot: /spotting episode/.test(document.querySelector('#summary').innerText),
    y: Math.round(document.querySelector('header.top').getBoundingClientRect().top), focus: document.activeElement?.tagName ?? '' }))()`);
  check("viewer (V2): a pasted Bundle's retracted, preliminary and other-subject entries are not drawn, and are counted near the top with a way to see them",
    /3 entries not shown: 1 retracted, 1 not final, 1 about someone else/.test(v2.aside) && /Show the entries not shown/.test(v2.aside) && /nothing recorded/.test(v2.mar10) && !v2.spot, `${v2.aside.slice(0, 90)} | ${v2.mar10} | spotting ${v2.spot}`);
  check("viewer (V8): after Show, the record is scrolled to and its heading focused", v2.y >= 0 && v2.y < 400 && v2.focus === "H1", `header at ${v2.y}px, focus ${v2.focus}`);
  if (shots) { await p.ev("window.scrollTo(0, 0)"); await p.shot(`${out}/review-v2-pasted-390.png`, { viewport: true }); }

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
