/**
 * Browser checks for the calendar import, from the UX review's findings:
 *
 *   import X1  without JavaScript the page says so instead of "Loading…"
 *          X2  the saved QR picture is named for the record's window
 *          I1  titles the rule does not match are listed with the reason and can be ticked; the
 *              rule is stated; a file that is not a calendar is called that
 *
 * Exported for check-site.ts: run({ p, base, check, out, shots }), with base ending in `/`.
 */
import type { Page } from "./cdp.ts";

type Check = (name: string, ok: boolean, detail?: string) => void;

/** A calendar with four period events, a dentist appointment and one titled in German ("Regel"). */
const MY_CALENDAR = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//review//test//EN",
  ...[["1", "20260105", "20260110", "Period"], ["2", "20260202", "20260207", "period (heavy)"], ["3", "20260215", "", "Spotting"], ["4", "20260302", "20260306", "🩸 Menstruation"], ["6", "20260330", "20260403", "Regel"]]
    .flatMap(([uid, s, e, t]) => ["BEGIN:VEVENT", `UID:${uid}@review`, `DTSTART;VALUE=DATE:${s}`, ...(e ? [`DTEND;VALUE=DATE:${e}`] : []), `SUMMARY:${t}`, "END:VEVENT"]),
  "BEGIN:VEVENT", "UID:5@review", "DTSTART:20260310T150000Z", "DTEND:20260310T160000Z", "SUMMARY:Dentist", "END:VEVENT", "END:VCALENDAR"].join("\r\n");

export async function run(ctx: { p: Page; base: string; check: Check; out: string; shots: boolean }): Promise<void> {
  const { p, base, check, out, shots } = ctx;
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

  /* ---- X1: no JavaScript ---- */
  await p.send("Emulation.setScriptExecutionDisabled", { value: true });
  const nojs: string[] = [];
  for (const pg of ["codecs/cycle-log/import/"]) {
    await p.goto("about:blank");
    await p.goto(base + pg);
    await Bun.sleep(300);
    const r = await p.ev<{ app: boolean; text: string }>("({ app: getComputedStyle(document.getElementById('app')).display !== 'none', text: document.querySelector('main')?.innerText ?? '' })").catch(() => ({ app: true, text: "" }));
    if (r.app || !/needs JavaScript/.test(r.text)) nojs.push(`${pg}: ${r.app ? "Loading… shown; " : ""}${r.text.slice(0, 80)}`);
    if (shots) await p.shot(`${out}/nojs-${pg.replace("/", "")}-390-16.png`, { viewport: true });
  }
  await p.send("Emulation.setScriptExecutionDisabled", { value: false });
  check("import X1: without JavaScript the page says what it needs instead of \"Loading…\"", !nojs.length, nojs.join("; "));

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
  check("import: no console errors in these checks", !p.logs.length, p.logs.join(" | "));
}
