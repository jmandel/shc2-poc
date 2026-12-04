/**
 * Browser checks for the fit page and the calendar import, from the UX review's findings:
 *
 *   fit    F1  a Bundle whose reading leaves resources out is never described as "nothing was lost";
 *              what was left out is named, and that a receiver will not know it existed
 *          F2  the starting point, target and rule table (order, switches) are in the address, survive
 *              a reload, and a pasted Bundle is asked for again rather than lost silently
 *          F3  flow "none" left out marks its row as changed, and the receiver's entry count is
 *              explained kind by kind
 *          F4  rules are named in words with what they save; a row moved by keyboard keeps the focus
 *          X1  without JavaScript the page says so instead of "Loading…"
 *          X2  the saved QR picture is named for the record's window
 *   import I1  titles the rule does not match are listed with the reason and can be ticked; the
 *              rule is stated; a file that is not a calendar is called that
 *
 * Exported for check-site.ts: run({ p, base, check, out, shots }), with base ending in /shc2-poc/.
 */
import type { Page } from "./cdp.ts";
import { SAMPLES } from "../../../codecs/cycle-log/sample.ts";
import { stringify, toBundle } from "../../../codecs/cycle-log/to-bundle.ts";
import { CYCLE_LOG_CS } from "../../../codecs/cycle-log/vocab.ts";

type Check = (name: string, ok: boolean, detail?: string) => void;

/** A calendar with four period events, a dentist appointment and one titled in German ("Regel"). */
const MY_CALENDAR = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//review//test//EN",
  ...[["1", "20260105", "20260110", "Period"], ["2", "20260202", "20260207", "period (heavy)"], ["3", "20260215", "", "Spotting"], ["4", "20260302", "20260306", "🩸 Menstruation"], ["6", "20260330", "20260403", "Regel"]]
    .flatMap(([uid, s, e, t]) => ["BEGIN:VEVENT", `UID:${uid}@review`, `DTSTART;VALUE=DATE:${s}`, ...(e ? [`DTEND;VALUE=DATE:${e}`] : []), `SUMMARY:${t}`, "END:VEVENT"]),
  "BEGIN:VEVENT", "UID:5@review", "DTSTART:20260310T150000Z", "DTEND:20260310T160000Z", "SUMMARY:Dentist", "END:VEVENT", "END:VCALENDAR"].join("\r\n");

/** The minimal sample with resources the model cannot carry: an Immunization, and a Condition with a code that has no system. */
function bundleWithExtras(): string {
  const b = JSON.parse(stringify(toBundle(SAMPLES.find((s) => s.name === "minimal")!.model)));
  const patient = b.entry.find((e: any) => e.resource.resourceType === "Patient");
  const ref = patient ? { reference: patient.fullUrl } : undefined;
  b.entry.push(
    { fullUrl: "urn:uuid:0f4b2a8e-6a51-4c3e-9d0e-2f7a1b9c4d01", resource: { resourceType: "Immunization", status: "completed", vaccineCode: { coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "141", display: "Influenza, seasonal, injectable" }] }, ...(ref ? { patient: ref } : {}), occurrenceDateTime: "2026-01-10" } },
    { fullUrl: "urn:uuid:0f4b2a8e-6a51-4c3e-9d0e-2f7a1b9c4d02", resource: { resourceType: "Condition", code: { text: "Migraine" }, ...(ref ? { subject: ref } : {}) } },
  );
  return JSON.stringify(b);
}

/** The minimal sample with its bleeding and flow written in the Period Tracking guide's code system. */
function guideBundle(): string {
  return stringify(toBundle(SAMPLES.find((s) => s.name === "minimal")!.model)).replaceAll(`"system":"${CYCLE_LOG_CS}","code":"menstrual-`, `"system":"https://cycle.fhir.me/CodeSystem/cycle","code":"menstrual-`)
    .replace(/"system":"[^"]*","code":"flow-(none|spotting|light|moderate|heavy)"/g, `"system":"https://cycle.fhir.me/CodeSystem/cycle","code":"flow-$1"`);
}

export async function run(ctx: { p: Page; base: string; check: Check; out: string; shots: boolean }): Promise<void> {
  const { p, base, check, out, shots } = ctx;
  const settled = async (action: string, timeout = 90000) => {
    const before = await p.ev<string>("document.body.dataset.ready ?? ''");
    await p.ev(action);
    await p.waitFor(`document.body.dataset.settled && (document.body.dataset.ready ?? '') !== ${JSON.stringify(before)}`, timeout);
    await Bun.sleep(50);
  };
  const openFit = async (hash: string) => {
    await p.goto("about:blank");
    await p.goto(`${base}codecs/cycle-log/fit/${hash}`, "document.body.dataset.ready && document.body.dataset.settled && (document.getElementById('plan-table') || document.getElementById('restore-note') || document.getElementById('unreachable') || document.getElementById('refused'))", 120000);
    await Bun.sleep(100);
  };
  const paste = (text: string) => `(() => { const s = document.getElementById('start'); s.value = 'pasted'; s.dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('paste').value = ${JSON.stringify(text)}; document.getElementById('read').click(); })()`;
  const shotsAt = async (name: string, selector: string | null, sizes: [number, number][] = [[390, 16], [360, 21], [412, 21], [1280, 16]]) => {
    if (!shots) return;
    for (const [w, f] of sizes) {
      // a screen's worth from the top of the part, as seen (a clipped capture beyond the viewport lays the page out again without the emulated text size)
      await p.viewport(w, f, w >= 1000 ? 800 : 900);
      await Bun.sleep(400);
      if (selector) await p.ev(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'start' })`);
      await Bun.sleep(100);
      await p.shot(`${out}/${name}-${w}-${f}.png`, selector ? { viewport: true } : { full: true });
    }
    await p.viewport(390, 16);
  };
  await p.viewport(390, 16);
  p.logs.length = 0;

  /* ---- F1: what reading the Bundle left out is said; never "nothing was lost" ---- */
  await openFit("");
  await settled(paste(bundleWithExtras()));
  await p.waitFor("document.getElementById('reduced-mark')", 30000);
  const f1 = await p.ev<{ notCarried: string; mark: string; all: string }>("({ notCarried: document.getElementById('not-carried')?.innerText ?? '', mark: document.getElementById('reduced-mark')?.innerText ?? '', all: document.getElementById('plan-body').innerText + ' ' + document.getElementById('result-body').innerText })");
  check("fit F1: a pasted Bundle with an Immunization and an uncoded Condition names both as not carried, says a receiver will not know they existed, and never says nothing was lost",
    /Immunization/.test(f1.notCarried) && /Condition/.test(f1.notCarried) && /will not know/.test(f1.notCarried) && !/nothing was lost/i.test(f1.all) && !p.logs.length,
    `${f1.notCarried.replace(/\s+/g, " ").slice(0, 240)} | ${f1.mark} ${p.logs.join(" ")}`);
  await shotsAt("fit-f1-result", "#summary-line");

  /* ---- F2: the pasted Bundle is not in the address; a reload asks for it again and keeps the rules ---- */
  await settled("(() => { const v = document.getElementById('tver'); document.querySelector('input[name=tkind][value=qr]').checked = true; v.value = '25'; v.dispatchEvent(new Event('change', { bubbles: true })); })()");
  const pastedHash = await p.ev<string>("location.hash");
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/fit/${pastedHash}`, "document.getElementById('restore-note')", 60000).catch(() => {});
  const restore = await p.ev<{ note: string; box: boolean; start: string; ver: string }>("({ note: document.getElementById('restore-note')?.innerText ?? '', box: !document.getElementById('paste-box')?.hidden, start: document.getElementById('start')?.value ?? '', ver: document.getElementById('tver')?.value ?? '' })");
  check("fit F2: a pasted Bundle leaves only from=pasted in the address (no Bundle in it); on reload the page says the Bundle cannot be brought back, opens the paste box and keeps the target",
    /from=pasted/.test(pastedHash) && pastedHash.length < 400 && !/Immunization|resourceType/.test(decodeURIComponent(pastedHash)) && /cannot be brought back/.test(restore.note) && restore.box && restore.start === "pasted" && restore.ver === "25",
    `${pastedHash}; ${JSON.stringify(restore).slice(0, 200)}`);
  await shotsAt("fit-f2-restore", "#input");
  await settled(paste(bundleWithExtras()));
  const keptVer = await p.ev<string>("document.getElementById('tver')?.value ?? ''");
  check("fit F2: pasting the Bundle again after the reload uses the address's target", keptVer === "25" && !!(await p.ev("!!document.getElementById('result-bytes')")), keptVer);

  /* ---- the Period Tracking guide's codes: offered only for a Bundle that has them, off by default, kept in the address ---- */
  await openFit("#from=sample:minimal");
  const noGuide = await p.ev<boolean>("!!document.getElementById('guide')");
  await settled(paste(guideBundle()));
  const g0 = await p.ev<{ box: boolean; on: boolean; label: string }>("(() => { const g = document.getElementById('guide'); return { box: !!g, on: !!g?.checked, label: g?.closest('label')?.innerText ?? '' }; })()");
  await settled("document.getElementById('guide').click()");
  const g1 = await p.ev<{ on: boolean; report: string; hash: string }>("({ on: !!document.getElementById('guide')?.checked, report: document.getElementById('report-body').innerText, hash: location.hash })");
  check("fit: the Period Tracking guide option appears only for a Bundle with the guide's codes, off by default, with its wording; ticked, the report names the recoding and the address keeps it",
    !noGuide && g0.box && !g0.on && /This Bundle uses codes from the Period Tracking guide; read them as this project's bleeding, flow and symptom codes/.test(g0.label)
      && g1.on && /Period Tracking guide/.test(g1.report) && /guide=1/.test(g1.hash), `before ${noGuide}, ${JSON.stringify(g0)}, after ${g1.on} ${g1.hash}`);
  if (shots) await p.shot(`${out}/fit-guide-codes-390.png`, { viewport: true });

  /* ---- F2: the rule table as set (a row moved, a row switched off) survives a reload ---- */
  await openFit("#from=sample:power-tracker");
  const tableOf = "[...document.querySelectorAll('#plan-table tr[data-rule]')].map((r) => r.dataset.rule + (r.querySelector('input[data-on]').checked ? '+' : '-')).join(',')";
  await settled("document.querySelector('[data-down=\"0\"]').click()", 60000);
  await settled("document.querySelector('[data-on=\"2\"]').click()", 60000);
  const sel1 = await p.ev<{ hash: string; rows: string; bytes: string }>(`({ hash: location.hash, rows: ${tableOf}, bytes: document.getElementById('result-bytes')?.textContent ?? '' })`);
  await p.goto("about:blank");
  await p.goto(`${base}codecs/cycle-log/fit/${sel1.hash}`, "document.body.dataset.ready && document.body.dataset.settled && document.getElementById('plan-table')", 120000).catch(() => {});
  const sel2 = await p.ev<{ rows: string; bytes: string; which: string }>(`({ rows: ${tableOf}, bytes: document.getElementById('result-bytes')?.textContent ?? '', which: document.getElementById('table-which')?.textContent ?? '' })`);
  check("fit F2: power-tracker's rule table with a row moved and one switched off comes back the same after a reload (rows, switches, card bytes), and says it is the person's order",
    /rules=/.test(sel1.hash) && sel2.rows === sel1.rows && sel2.bytes === sel1.bytes && /Your order/.test(sel2.which), `${sel1.rows} | ${sel2.rows}; ${sel1.bytes} / ${sel2.bytes}; ${sel2.which}`);

  /* ---- F3: flow "none" left out marks the Bleeding row; the entry count is explained ---- */
  await openFit("#from=sample:power-tracker");
  const f3 = await p.ev<{ bleeding: string; changed: boolean; note: string; first: string }>("(() => { const tr = [...document.querySelectorAll('#compare tr')].find((r) => /^Bleeding/.test(r.querySelector('th')?.textContent ?? '')); return { bleeding: tr?.innerText.replace(/\\s+/g, ' ') ?? '', changed: !!tr?.classList.contains('changed'), note: document.getElementById('entry-note')?.innerText.replace(/\\s+/g, ' ') ?? '', first: document.querySelector('#plan-table tr[data-rule]')?.dataset.rule ?? '' }; })()");
  check("fit F3: with flow \"none\" left out in the planner's rules, the Bleeding row is marked changed and names the rule; the receiver's entries are explained by kind",
    f3.first === "flow-none" && f3.changed && /Lost: Flow/i.test(f3.bleeding) && /flow/i.test(f3.note) && /−\d/.test(f3.note),
    `${f3.first}; ${f3.bleeding.slice(0, 200)}; ${f3.note.slice(0, 200)}`);
  await shotsAt("fit-f3-compare", "#compare");

  /* ---- F4: rules in words; a row moved by keyboard keeps the focus ---- */
  const f4 = await p.ev<{ rules: string[]; saves: string[] }>("({ rules: [...document.querySelectorAll('#plan-table td.rule')].map((t) => t.textContent.trim()), saves: [...document.querySelectorAll('#plan-table td[data-label=\"Saves\"]')].map((t) => t.textContent) })");
  check("fit F4: each rule is named in words, with what it saves",
    f4.rules.length > 0 && f4.rules.every((t) => t && !/^\w+\(/.test(t)) && f4.saves.length === f4.rules.length && f4.saves.every((x) => /^(\+?[\d,]+|nothing left to do)$/.test(x)), `${f4.rules.slice(0, 3).join(" | ")}; ${f4.saves.slice(0, 3).join(" | ")}`);
  const second = await p.ev<string>("document.querySelectorAll('#plan-table tr[data-rule]')[1].dataset.rule");
  await p.ev("document.querySelector('[data-up=\"1\"]').focus()");
  const before4 = await p.ev<string>("document.body.dataset.ready ?? ''");
  // Enter on a focused button, as a keyboard sends it (keyDown with its text activates the button)
  await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await p.waitFor(`document.body.dataset.settled && document.body.dataset.ready !== ${JSON.stringify(before4)}`, 60000).catch(() => {});
  const k4 = await p.ev<{ first: string; focusRow: string }>("({ first: document.querySelector('#plan-table tr[data-rule]').dataset.rule, focusRow: document.activeElement?.closest('tr')?.dataset.rule ?? '' })");
  check("fit F4: Enter on a row's up button moves it up one place and the focus stays with the moved row", k4.first === second && k4.focusRow === second, `${second} → first ${k4.first}, focus on ${k4.focusRow}`);

  /* ---- X2: the saved picture is named for the record's window ---- */
  await p.waitFor("document.body.dataset.settled && document.querySelector('#copy-link [data-save]')", 60000).catch(() => {});
  await Bun.sleep(300);
  await p.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
  const x2 = await p.ev<{ status: string; start: string }>("(() => { document.querySelector('#copy-link [data-save]')?.click(); return { status: document.querySelector('#copy-link [data-copy-status]')?.textContent ?? '', start: document.getElementById('summary-line')?.textContent ?? '' }; })()");
  check("fit X2: the saved QR picture is named cycle-record-<start>_<end>-qr.png (needs bindShare's file-name argument in site/shared/share.ts)",
    /cycle-record-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}-qr\.png/.test(x2.status), x2.status);

  /* ---- X1: no JavaScript ---- */
  await p.send("Emulation.setScriptExecutionDisabled", { value: true });
  const nojs: string[] = [];
  for (const pg of ["codecs/cycle-log/fit/", "codecs/cycle-log/import/"]) {
    await p.goto("about:blank");
    await p.goto(base + pg);
    await Bun.sleep(300);
    const r = await p.ev<{ app: boolean; text: string }>("({ app: getComputedStyle(document.getElementById('app')).display !== 'none', text: document.querySelector('main')?.innerText ?? '' })").catch(() => ({ app: true, text: "" }));
    if (r.app || !/needs JavaScript/.test(r.text)) nojs.push(`${pg}: ${r.app ? "Loading… shown; " : ""}${r.text.slice(0, 80)}`);
    if (shots) await p.shot(`${out}/nojs-${pg.replace("/", "")}-390-16.png`, { viewport: true });
  }
  await p.send("Emulation.setScriptExecutionDisabled", { value: false });
  check("fit and import X1: without JavaScript the page says what it needs instead of \"Loading…\"", !nojs.length, nojs.join("; "));

  /* ---- I1: the import lists what it does not use, states its rule, and lets titles be ticked ---- */
  // the paste box is drawn before the codec modules load; the page is wired (and sets data-ready) after
  const openImport = async () => { await p.goto("about:blank"); await p.goto(`${base}codecs/cycle-log/import/`, "document.getElementById('paste') && document.body.dataset.ready != null", 30000); };
  const readText = (t: string) => `(() => { document.getElementById('paste').value = ${JSON.stringify(t)}; document.getElementById('read').click(); })()`;
  await openImport();
  p.logs.length = 0;
  const rule = await p.ev<string>("(() => { const d = document.getElementById('rule'); d.open = true; return d.innerText; })()");
  await p.ev(readText(MY_CALENDAR));
  await p.waitFor("document.getElementById('ignored')", 20000);
  const i1 = await p.ev<{ rows: string[]; report: string }>("({ rows: [...document.querySelectorAll('#ignored tbody tr')].map((r) => r.innerText.replace(/\\s+/g, ' ')), report: document.getElementById('report').innerText.replace(/\\s+/g, ' ') })");
  check("import I1: the title rule is stated on the page, and the titles it does not match (Regel, Dentist) are listed with the reason",
    /menstruation/.test(rule) && /question mark/.test(rule) && i1.rows.some((r) => /Regel/.test(r) && /no bleeding word/.test(r)) && i1.rows.some((r) => /Dentist/.test(r)) && /4 events used/.test(i1.report),
    `${i1.rows.join(" | ")}; ${i1.report.slice(0, 160)}`);
  await shotsAt("import-i1-report", "#report");
  await p.ev("(() => { const c = [...document.querySelectorAll('[data-tick]')].find((x) => x.dataset.tick === 'Regel'); c.click(); })()");
  await Bun.sleep(200);
  const ticked = await p.ev<{ report: string; checked: boolean; focus: string }>("({ report: document.getElementById('report').innerText.replace(/\\s+/g, ' '), checked: !![...document.querySelectorAll('[data-tick]')].find((x) => x.dataset.tick === 'Regel')?.checked, focus: document.activeElement?.dataset?.tick ?? '' })");
  check("import I1: ticking \"Regel\" counts its event as bleeding days (5 events used, the window grows to take its days) and keeps the focus on its box",
    /5 events used \(1 of them because you ticked/.test(ticked.report) && /19 bleeding days/.test(ticked.report) && ticked.checked && ticked.focus === "Regel" && !/outside the window/.test(ticked.report),
    `${ticked.report.slice(0, 220)}; focus ${ticked.focus}`);
  await openImport();
  await p.ev(readText("hello this is not a calendar"));
  await p.waitFor("(document.getElementById('report')?.innerText ?? '').trim().length > 0", 10000).catch(() => {});
  const notCal = await p.ev<string>("document.getElementById('report').innerText");
  check("import I1: a file that is not a calendar is called that, not \"0 events\"", /This is not a calendar file/.test(notCal) && !/0 events/.test(notCal), notCal.replace(/\s+/g, " ").slice(0, 160));
  await shotsAt("import-i1-notcalendar", "#report", [[390, 16]]);
  // X2 on the import: the saved picture's name
  await openImport();
  await p.ev(readText(MY_CALENDAR));
  await p.waitFor("document.getElementById('make')", 20000);
  await p.ev("document.getElementById('make').click()");
  await p.waitFor("document.querySelector('#copy-link')?.dataset.shareMode", 20000).catch(() => {});
  const ix2 = await p.ev<string>("(() => { document.querySelector('#copy-link [data-save]')?.click(); return document.querySelector('#copy-link [data-copy-status]')?.textContent ?? ''; })()");
  check("import X2: the saved QR picture is named cycle-record-2026-01-05_2026-03-05-qr.png (needs bindShare's file-name argument in site/shared/share.ts)", ix2.includes("cycle-record-2026-01-05_2026-03-05-qr.png"), ix2);
  check("fit and import: no console errors in these checks", !p.logs.length, p.logs.join(" | "));
}
