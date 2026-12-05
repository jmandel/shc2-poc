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
import { CYCLE_LOG_CS } from "../../../codecs/cycle-log/vocab.ts";
import type { Page } from "./cdp.ts";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { addDays, normalize } from "../../../codecs/cycle-log/model.ts";
import { decodeCard, encodeModel, load } from "../../../codecs/cycle-log/codec-host.ts";
import { REPEAT_DAYS, repeatsModel } from "../repeats-record.ts";
import { apply } from "../../../codecs/cycle-log/lift/plan.ts";
import { presentParts, type Step } from "../../../codecs/cycle-log/lift/steps.ts";
import { stringify, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { pack } from "../../../src/card.ts";
import { bytesToDigits } from "../../../src/transport.ts";

type Check = (name: string, ok: boolean, detail?: string) => void;
export interface Ctx { p: Page; base: string; check: Check; out: string; shots: boolean }

const READY = "!!document.querySelector('#summary') && !!document.querySelector('#day .dp-body')";
const CYC = CYCLE_LOG_CS;
const CYCLE_LOG_ID = (JSON.parse(readFileSync(join(import.meta.dir, "../../../registry.json"), "utf8")).codecs as { id: number; name: string }[]).find((c) => c.name === "cycle-log")!.id;

/** A card of a model, as the viewer's samples are made (registered cycle-log codec). */
function cardDigits(codec: Awaited<ReturnType<typeof load>>, model: any): string {
  const enc = encodeModel(codec, JSON.stringify(normalize(model)));
  if (enc.status !== 0) throw new Error(`the codec refused the model: ${enc.text}`);
  return bytesToDigits(pack({ codec: { id: CYCLE_LOG_ID }, input: enc.bytes }));
}

/** power-tracker reduced far down: explicit negatives and most parts left out by the planner's steps, and (as another sender might) the flow amounts not sent. */
function reducedModel() {
  const m = SAMPLES.find((s) => s.name === "power-tracker")!.model;
  const keep = new Set(["bleeding", "bbt", "pregnancyTest", "intervals", "progesteroneTest", "ovulationTest"]);
  const steps: Step[] = [{ kind: "negatives", scope: "bleeding" }, ...presentParts(m).filter((p) => !keep.has(p)).map((p) => ({ kind: "omit", scope: p }) as Step)];
  const r = apply(m, steps);
  r.bleeding = r.bleeding.map((v) => (v == null ? v : "bleeding")) as typeof r.bleeding;
  return r;
}

/** A Bundle like one a person might paste (the usability review's my-bundle.json): bleeding with the Period Tracking
 *  guide's codes, a timed temperature, a blood pressure panel, a Condition with text only, a retracted bleeding entry
 *  and an Immunization. */
const GUIDE = "https://cycle.fhir.me/CodeSystem/cycle";
function pastedBundle(): string {
  const subject = { reference: "urn:uuid:p1" };
  const bleed = (d: string, status = "final") => ({ resource: { resourceType: "Observation", status, code: { coding: [{ system: GUIDE, code: "menstrual-bleeding" }] }, subject, effectiveDateTime: d, valueBoolean: true } });
  return JSON.stringify({ resourceType: "Bundle", type: "collection", entry: [
    { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1", birthDate: "1990-05-01" } },
    bleed("2026-03-02"), bleed("2026-03-03"), bleed("2026-03-30"),
    { resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: "http://loinc.org", code: "8310-5", display: "Body temperature" }] }, subject, effectiveDateTime: "2026-03-05T06:30:00Z", valueQuantity: { value: 36.45, unit: "Cel", system: "http://unitsofmeasure.org", code: "Cel" } } },
    { resource: { resourceType: "Observation", status: "final", code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] }, subject, effectiveDateTime: "2026-03-06", component: [{ code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 128, unit: "mm[Hg]" } }, { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 82, unit: "mm[Hg]" } }] } },
    { resource: { resourceType: "Condition", clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] }, code: { text: "Migraine" }, subject } },
    bleed("2026-03-10", "entered-in-error"),
    { resource: { resourceType: "Immunization", status: "completed", vaccineCode: { text: "flu" }, patient: subject, occurrenceDateTime: "2026-02-01" } },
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
  const lazy = await p.ev<string[]>("performance.getEntriesByType('resource').map((r) => r.name).filter((n) => n.includes('/paste-'))");
  check("viewer: opening a card does not load the lifter (the paste chunk loads on the first paste or drop)", !lazy.length, lazy.join(", "));

  /* V2: a pasted Bundle goes through the lifter. Carried exactly: the codec's Bundle is drawn at once. */
  const paste = async (json: string) => {
    await p.goto("about:blank");
    await p.goto(view, "!!document.querySelector('#paste')", 30000);
    p.logs.length = 0;
    await p.ev(`window.scrollTo(0, document.body.scrollHeight); document.getElementById('paste').value = ${JSON.stringify(json)}; document.getElementById('show').click()`);
    await p.waitFor("!!document.querySelector('#summary') || !!document.querySelector('#paste-report') || !!document.querySelector('[role=alert]')", 20000).catch(() => {});
    await Bun.sleep(200);
  };
  const minimal = stringify(toBundle(SAMPLES.find((s) => s.name === "minimal")!.model));
  await paste(minimal);
  const ex = await p.ev<{ line: string; report: boolean; reduced: boolean; json: string; focus: string; chunk: boolean }>(`(() => ({
    line: document.getElementById('pasted-line')?.innerText ?? '', report: !!document.getElementById('paste-report'), reduced: !!document.getElementById('reduced-note'),
    json: document.getElementById('fhir-json')?.innerText ?? '', focus: document.activeElement?.tagName ?? '',
    chunk: performance.getEntriesByType('resource').some((r) => r.name.includes('/paste-') && r.name.endsWith('.js')) }))()`);
  check("viewer (V2): a pasted Bundle carried as written is drawn at once from the codec's Bundle, not marked reduced, with the lifter loaded only now",
    /Read from a pasted Bundle: all \d+ resources carried as written/.test(ex.line) && !ex.report && !ex.reduced && ex.chunk && ex.focus === "H1" && !p.logs.length, `${ex.line.slice(0, 90)} | report ${ex.report} reduced ${ex.reduced} chunk ${ex.chunk} focus ${ex.focus} ${p.logs.join(" ")}`);

  /* V2: written differently with nothing lost (the Patient contained in every fact): drawn at once, with a note that opens to the list */
  const contained = JSON.parse(minimal);
  const pat = contained.entry.find((e: any) => e.resource.resourceType === "Patient");
  contained.entry = contained.entry.filter((e: any) => e !== pat).map((e: any) => (e.resource.subject ? { ...e, resource: { ...e.resource, contained: [{ ...pat.resource, id: "p" }], subject: { reference: "#p" } } } : e));
  await paste(JSON.stringify(contained));
  const sp = await p.ev<{ line: string; tag: string; report: boolean; reduced: boolean }>(`(() => { const l = document.getElementById('pasted-line'); return { line: l?.innerText ?? '', tag: l?.tagName ?? '', report: !!document.getElementById('paste-report'), reduced: !!document.getElementById('reduced-note') }; })()`);
  check("viewer (V2): a Bundle written differently with nothing lost is drawn at once, not marked reduced, with a one-line note that opens to the differences",
    sp.tag === "DETAILS" && /Read from a pasted Bundle with \d+ differences? in how it is written; nothing was lost/.test(sp.line) && !sp.report && !sp.reduced, `${sp.tag} ${sp.line.slice(0, 140)} | report ${sp.report} reduced ${sp.reduced}`);

  /* V2: not carried exactly: the lift report, and nothing drawn until Continue */
  await paste(pastedBundle());
  const rep = await p.ev<{ t: string; summary: boolean; svg: number; cont: boolean; allow: string[]; guide: boolean | null; fit: boolean; focus: string }>(`(() => ({
    t: document.getElementById('app').innerText, summary: !!document.getElementById('summary'), svg: document.querySelectorAll('#app svg, #app .cal').length,
    cont: document.getElementById('paste-continue')?.disabled ?? null, allow: [...document.querySelectorAll('[data-allow]')].map((e) => e.dataset.allow + (e.checked ? '+' : '-')),
    guide: document.getElementById('guide')?.checked ?? null, fit: !!document.querySelector('a[data-fit-open][href="../codecs/cycle-log/fit/#from=pasted"]'), focus: document.activeElement?.tagName ?? '' }))()`);
  check("viewer (V2): a Bundle not carried exactly shows the lift report, draws nothing of the record, and cannot continue while the retracted entry blocks",
    !rep.summary && rep.svg === 0 && rep.cont === true && rep.allow.join() === "retracted-" && /Items that change meaning/.test(rep.t) && !/1990/.test(rep.t) && rep.fit && rep.focus === "H1",
    `summary ${rep.summary} svg ${rep.svg} continue disabled ${rep.cont} allow ${rep.allow.join()} focus ${rep.focus}`);
  check("viewer (V2): the report offers the Period Tracking guide option, off by default, with its wording",
    rep.guide === false && /This Bundle uses codes from the Period Tracking guide; read them as this project's bleeding, flow and symptom codes/.test(rep.t), `guide ${rep.guide}`);
  if (shots) { await p.ev("window.scrollTo(0, 0)"); await p.shot(`${out}/review-v2-paste-report-390.png`, { viewport: true }); }

  /* V2: allowing the group lists what is left out; Continue draws the reduced record, with the counts and the fit link */
  await p.ev("document.querySelector('[data-allow=retracted]').click()");
  await Bun.sleep(200);
  const al = await p.ev<{ t: string; cont: boolean | null; checked: boolean; focus: string }>(`(() => ({ t: document.getElementById('paste-report').innerText,
    cont: document.getElementById('paste-continue')?.disabled ?? null, checked: document.querySelector('[data-allow=retracted]').checked, focus: document.activeElement?.dataset?.allow ?? '' }))()`);
  check("viewer (V2): with the retracted group allowed, the report lists the Immunization and the uncoded Condition as left out, and Continue is offered",
    al.cont === false && al.checked && /Not carried \(the card is marked reduced\)/.test(al.t) && /Nearly any Bundle not written by this project's decoder/.test(al.t) && /Immunization/.test(al.t) && /Condition/.test(al.t) && al.focus === "retracted", `continue disabled ${al.cont}, focus ${al.focus}, ${al.t.replace(/\s+/g, " ").slice(0, 160)}`);
  if (shots) await p.shot(`${out}/review-v2-paste-allowed-390.png`, { viewport: false });
  await p.ev("document.getElementById('paste-continue').click()");
  await p.waitFor("!!document.querySelector('#summary')", 15000).catch(() => {});
  await Bun.sleep(200);
  const v2 = await p.ev<{ line: string; reduced: boolean; mar10: string; y: number; focus: string; fit: boolean }>(`(() => ({
    line: document.getElementById('pasted-line')?.innerText ?? '', reduced: !!document.getElementById('reduced-note'),
    mar10: [...document.querySelectorAll('.cal [data-i]')].map((c) => c.getAttribute('aria-label')).find((l) => l.startsWith('Mar 10, 2026')) ?? '',
    y: Math.round(document.querySelector('header.top').getBoundingClientRect().top), focus: document.activeElement?.tagName ?? '',
    fit: !!document.querySelector('#pasted-line a[data-fit-open][href="../codecs/cycle-log/fit/#from=pasted"]') }))()`);
  check("viewer (V2): after Continue, the reduced record is shown with the reduced notice, the counts and a link to the fit page; the retracted Mar 10 is not bleeding",
    v2.reduced && /This record came from a pasted Bundle that holds more than a card can: of its 9 resources, \d+ carried as written, \d+ written differently \(nothing lost\) and \d+ not carried in full/.test(v2.line) && v2.fit && /^Mar 10, 2026/.test(v2.mar10) && !/: bleeding(?! not)/.test(v2.mar10),
    `${v2.line.slice(0, 140)} | reduced ${v2.reduced} | ${v2.mar10}`);
  check("viewer (V8): after Continue, the record is scrolled to and its heading focused", v2.y >= 0 && v2.y < 400 && v2.focus === "H1", `header at ${v2.y}px, focus ${v2.focus}`);
  if (shots) { await p.ev("window.scrollTo(0, 0)"); await p.shot(`${out}/review-v2-pasted-390.png`, { viewport: true }); }

  /* V2: the fit link hands the same Bundle to the fit page's window by message, and stores nothing */
  const handed = await p.ev<{ url: string; same: boolean; stored: number }>(`(() => new Promise((done) => {
    // a same-origin frame stands in for the fit page's window: window.open returns it, and it receives the hand-over
    const f = document.createElement('iframe'); document.body.append(f); const w = f.contentWindow; let url = '', posted = null;
    w.addEventListener('message', (m) => { posted = m.data; });
    window.open = (u) => { url = u; return w; };
    document.querySelector('#pasted-line a[data-fit-open]').click();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'fit-ready' }, origin: location.origin, source: w }));
    setTimeout(() => { f.remove(); done({ url, same: posted?.type === 'fit-bundle' && posted.text === ${JSON.stringify(pastedBundle())}, stored: [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) => k !== 'shc2-share-choice').length }); }, 100);
  }))()`);
  check("viewer (V2): Open the same Bundle in the fit page opens fit/ and hands it the pasted text when it says it is ready; nothing is stored (the share option chosen is the only key, and holds no record data)",
    /\/fit\/#from=pasted$/.test(handed.url) && handed.same && handed.stored === 0, JSON.stringify(handed));

  /* V2: the fit page's side of the hand-off, driven from the viewer, which can read the fit window it opened (same origin) */
  const extras = JSON.parse(minimal);
  extras.entry.push({ fullUrl: "urn:uuid:imm-1", resource: { resourceType: "Immunization", status: "completed", vaccineCode: { text: "flu" }, patient: { reference: "resource:0" }, occurrenceDateTime: "2025-03-01" } });
  const extrasText = JSON.stringify(extras);
  await paste(extrasText);
  const viewerCounts = await p.ev<string>("(document.getElementById('counts')?.innerText ?? '').replace(/\\s+/g, ' ')");
  // 1. a fit window opened by hand: messages of the wrong shape, or from a window other than its opener, are ignored; the right one is read
  const fitUrl = `${base}codecs/cycle-log/fit/#from=pasted`;
  // window.open needs a user gesture: evaluated as one
  const gesture = (expression: string) => p.send("Runtime.evaluate", { expression, userGesture: true, awaitPromise: true });
  await gesture(`(() => { window.__w = window.open(${JSON.stringify(fitUrl)}, "_blank"); window.__ready = false; window.addEventListener('message', (e) => { if (e.source === window.__w && e.data?.type === 'fit-ready') window.__ready = true; }); })()`);
  await p.waitFor("window.__ready === true", 120000).catch(() => {});
  const fitRead = "(window.__w?.document.getElementById('source-line')?.textContent ?? '')";
  await p.ev(`(() => { const w = window.__w; w.postMessage({ type: 'fit-bundle', text: 42 }, location.origin); w.postMessage({ type: 'other', text: ${JSON.stringify(extrasText)} }, location.origin);
    const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.eval("parent.__w.postMessage({ type: 'fit-bundle', text: " + JSON.stringify(${JSON.stringify(extrasText)}) + " }, " + JSON.stringify(location.origin) + ")"); setTimeout(() => f.remove(), 500); })()`);
  await Bun.sleep(2000);
  const ignored = await p.ev<string>(fitRead);
  await p.ev(`window.__w.postMessage({ type: 'fit-bundle', text: ${JSON.stringify(extrasText)} }, location.origin)`);
  await p.waitFor(`/^Read /.test(${fitRead}) && !!window.__w.document.getElementById('counts')`, 120000).catch(() => {});
  const fitCounts = await p.ev<string>("(window.__w.document.getElementById('counts')?.innerText ?? '').replace(/\\s+/g, ' ')");
  const fitSource = await p.ev<string>(fitRead);
  await p.ev("window.__w.close()");
  check("viewer → fit hand-off: the fit page ignores a message of the wrong shape and one from a window other than its opener, then reads the Bundle its opener sends",
    !/^Read /.test(ignored) && /^Read the Bundle pasted in the viewer/.test(fitSource) && fitCounts === viewerCounts, `before: "${ignored.slice(0, 80)}"; after: "${fitSource.slice(0, 80)}"; counts ${fitCounts} vs ${viewerCounts}`);
  // 2. the link on the viewer's report: fit shows the same report for the same Bundle
  await paste(extrasText);
  await gesture("(() => { const o = window.open; window.open = (...a) => (window.__w2 = o.apply(window, a)); document.querySelector('a[data-fit-open]').click(); })()");
  await p.waitFor("!!window.__w2 && /^Read /.test(window.__w2.document.getElementById('source-line')?.textContent ?? '') && !!window.__w2.document.getElementById('counts')", 120000).catch(() => {});
  const linked = await p.ev<{ counts: string; source: string; stored: number }>("(() => { const d = window.__w2?.document; return { counts: (d?.getElementById('counts')?.innerText ?? '').replace(/\\s+/g, ' '), source: d?.getElementById('source-line')?.textContent ?? '', stored: window.__w2 ? window.__w2.localStorage.length + window.__w2.sessionStorage.length : -1 }; })()");
  await p.ev("window.__w2?.close()");
  check("viewer → fit hand-off: following the report's link, the fit page reads the same Bundle and shows the same counts as the viewer's report",
    !!viewerCounts && linked.counts === viewerCounts && /the Bundle pasted in the viewer/.test(linked.source) && /\/fit\//.test(fitUrl), `viewer "${viewerCounts}" fit "${linked.counts}" source "${linked.source.slice(0, 80)}" stored ${linked.stored}`);

  /* repeats and disagreements (MODEL.md §8): a card made from site/shared/repeats-record.ts; each day lists every entry the card holds */
  {
    const m = normalize(repeatsModel());
    const enc = encodeModel(codec, JSON.stringify(m));
    const b = JSON.parse(decodeCard(codec, enc.bytes).text);
    await open(`#shc2:/${bytesToDigits(pack({ codec: { id: CYCLE_LOG_ID }, input: enc.bytes }))}`);
    const code = (r: any) => r.code?.coding?.[0]?.code ?? (r.resourceType === "MedicationStatement" ? "med" : "");
    const LABEL: Record<string, string> = { "menstrual-bleeding": "Bleeding", "72514-3": "Pain, 0–10", symptom: "Symptoms", "8310-5": "Basal temperature", med: "Medications", "85354-9": "Blood pressure" };
    const bad: string[] = [];
    for (const d of [REPEAT_DAYS.untimedDisagrees, REPEAT_DAYS.sameTime, REPEAT_DAYS.identical, REPEAT_DAYS.bbtTwice, REPEAT_DAYS.bbtDiffer]) {
      const date = addDays(m.start, d);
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
