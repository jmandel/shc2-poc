import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { addDays, datedSpan, MAX_DAYS } from "../../../codecs/cycle-log/model-lib.ts";
import { loadCodec, missingFeatures, num, type CodecModule } from "../../site/shared/runtime.ts";
import { SCHEME, toLinkText } from "../../../src/transport.ts";
import { ruleText } from "../../core/import/rule.ts";
import { fmtRange } from "../../core/viewer/dates.ts";
import { importStore, useImportStore } from "../../stores/import-store.ts";
import { QrSvg } from "../QrSvg.tsx";
import { ShareCardActions } from "../ShareCardActions.tsx";
import { SiteLayout } from "../SiteLayout.tsx";
import { CycleLogToolNav } from "../explain/CycleLogToolNav.tsx";

const plural = (n: number, one: string, many = `${one}s`) =>
  `${num.format(n)} ${n === 1 ? one : many}`;

function siteRootUrl(): string {
  return typeof location !== "undefined"
    ? new URL("../../../", location.href).href.replace(/#.*$/, "")
    : "https://lab.smarthealth.cards/";
}

export function ImportApp() {
  const fileLabel = useImportStore((s) => s.fileLabel);
  const win = useImportStore((s) => s.win);
  const ticked = useImportStore((s) => s.ticked);
  const current = useImportStore((s) => s.current);
  const seen = useImportStore((s) => s.seen);
  const parseError = useImportStore((s) => s.parseError);
  const notCalendar = useImportStore((s) => s.notCalendar);
  const encodedCard = useImportStore((s) => s.encodedCard);
  const loadText = useImportStore((s) => s.loadText);
  const loadSample = useImportStore((s) => s.loadSample);
  const setWindow = useImportStore((s) => s.setWindow);
  const toggleTick = useImportStore((s) => s.toggleTick);
  const encodeWithCodec = useImportStore((s) => s.encodeWithCodec);

  const missing = useMemo(() => missingFeatures(), []);
  const ruleParagraphs = useMemo(() => ruleText(), []);

  const [dragOver, setDragOver] = useState(false);
  const [codecReady, setCodecReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [scrollNonce, setScrollNonce] = useState(0);

  const codecRef = useRef<WebAssembly.Module | null>(null);
  const codecPromiseRef = useRef<Promise<CodecModule> | null>(null);
  const pasteRef = useRef<HTMLTextAreaElement>(null);
  const reportRef = useRef<HTMLElement>(null);
  const lastTickedRef = useRef<string | null>(null);

  useEffect(() => {
    if (missing) return;
    let cancelled = false;
    const p = loadCodec();
    codecPromiseRef.current = p;
    p.then(
      (mod) => {
        if (cancelled) return;
        codecRef.current = mod.codec;
        if (typeof location !== "undefined" && location.hash === "#sample") {
          importStore.getState().loadSample();
          setScrollNonce((n) => n + 1);
        }
        setCodecReady(true);
      },
      (e: unknown) => {
        if (cancelled) return;
        console.error(e);
        setBootError((e as Error)?.message || String(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [missing]);

  useEffect(() => {
    if (!codecReady) return;
    document.body.dataset.ready = String(encodedCard.readyCount);
  }, [codecReady, encodedCard.readyCount]);

  useEffect(() => {
    if (scrollNonce === 0) return;
    reportRef.current?.scrollIntoView({ block: "start" });
  }, [scrollNonce]);

  useEffect(() => {
    const title = lastTickedRef.current;
    if (title == null) return;
    lastTickedRef.current = null;
    const inputs = document.querySelectorAll<HTMLInputElement>("#ignored input[data-tick]");
    for (const el of inputs) {
      if (el.dataset.tick === title) {
        el.focus();
        break;
      }
    }
  }, [ticked]);

  const handleLoadText = (content: string, label: string) => {
    loadText(content, label);
    setScrollNonce((n) => n + 1);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => {
    setDragOver(false);
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) {
      handleLoadText(await f.text(), `the file ${f.name}`);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) {
      handleLoadText(await f.text(), `the file ${f.name}`);
    }
  };

  const handleSample = () => {
    loadSample();
    setScrollNonce((n) => n + 1);
  };

  const handleReadPaste = () => {
    const t = pasteRef.current?.value ?? "";
    if (t.trim()) {
      handleLoadText(t, "the pasted text");
    }
  };

  const handleToggleTick = (title: string) => {
    lastTickedRef.current = title;
    toggleTick(title);
  };

  const handleMake = async () => {
    let codec = codecRef.current;
    if (!codec && codecPromiseRef.current) {
      try {
        const mod = await codecPromiseRef.current;
        codec = mod.codec;
        codecRef.current = codec;
      } catch (e) {
        setBootError((e as Error)?.message || String(e));
        return;
      }
    }
    if (!codec) return;
    await encodeWithCodec(codec, siteRootUrl());
  };

  const reportView = useMemo(() => {
    if (!current) return null;
    const { report: r, model: m } = current;
    const notUsed = seen.unmatched.reduce((a, u) => a + u.events, 0);
    const tickedEvents = seen.ticked.reduce((a, u) => a + u.events, 0);
    const choices = [
      ...seen.ticked.map((u) => ({ ...u, on: true })),
      ...seen.unmatched.map((u) => ({ ...u, on: false })),
    ].sort((a, b) => b.events - a.events || a.title.localeCompare(b.title));

    const states = new Map<string, number>();
    for (const e of m.bleeding ?? []) {
      const k =
        typeof e.value === "string"
          ? e.value
          : (e.value.text ??
            ("coding" in e.value
              ? (e.value.coding[0]?.display ?? e.value.coding[0]?.code ?? "other")
              : "other"));
      states.set(k, (states.get(k) ?? 0) + 1);
    }

    return { r, m, notUsed, tickedEvents, choices, states };
  }, [current, seen]);

  const settingsSpan = useMemo(() => {
    if (!current) return null;
    return win
      ? { start: win.start, end: addDays(win.start, win.days - 1), days: win.days }
      : datedSpan(current.model);
  }, [current, win]);

  const resultMeta = useMemo(() => {
    if (!encodedCard.card || !encodedCard.digits || !current) return null;
    const root = siteRootUrl();
    const sp = datedSpan(current.model);
    const cap = sp ? `Cycle record, ${fmtRange(sp.start, sp.end)}` : "Cycle record";
    const file = sp ? `cycle-record-${sp.start}_${sp.end}-qr.png` : "cycle-record-qr.png";
    return {
      card: encodedCard.card,
      digits: encodedCard.digits,
      qr: encodedCard.qr,
      link: toLinkText(encodedCard.card, `${root}#`),
      digitsLength: `${root}#${SCHEME}`.length + encodedCard.digits.length,
      caption: [cap, "Open with a phone camera"],
      fileName: file,
    };
  }, [encodedCard.card, encodedCard.digits, encodedCard.qr, current]);

  return (
    <SiteLayout current="codecs" root="../../../">
      <nav className="crumbs" aria-label="Breadcrumb">
        <ol>
          <li>
            <a href="../../">Codecs</a>
          </li>
          <li>
            <a href="../">cycle-log</a>
          </li>
          <li aria-current="page">Import a calendar</li>
        </ol>
      </nav>
      <CycleLogToolNav active="import" />
      <div id="app">
        {missing ? (
          <>
            <div className="pagehead">
              <h1>Import a calendar</h1>
            </div>
            <p className="error" role="alert">
              {missing}
            </p>
          </>
        ) : (
          <>
            <div className="pagehead">
              <h1>Import a calendar</h1>
              <p className="lede">
                Many people keep their periods in a calendar. Turn the period days in a calendar
                export into a record, with its card and QR code.
              </p>
              <p>
                Your calendar file is parsed locally in your browser — nothing is uploaded or sent
                to any server. Only events whose titles have a period, bleeding or spotting word (in
                English, such as &quot;period&quot;, &quot;menstruation&quot; or
                &quot;spotting&quot;) are used. Every other event is listed after reading, with the
                reason, and you can tick any of them to count it.
              </p>
              <details id="rule">
                <summary>How event titles are matched</summary>
                {ruleParagraphs.map((p, i) => (
                  <p key={i}>{p}</p>
                ))}
              </details>
            </div>

            <section id="input">
              <h2>1. The calendar file</h2>
              <div
                className={dragOver ? "drop over" : "drop"}
                id="drop"
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <p>
                  Drop an <code>.ics</code> file here, choose one, or paste its text. Google
                  Calendar, Apple Calendar and Outlook export this format.
                </p>
                <p className="actions">
                  <label className="button small" htmlFor="file">
                    Choose a file
                  </label>
                  <input
                    type="file"
                    id="file"
                    accept=".ics,text/calendar"
                    hidden
                    onChange={handleFileChange}
                  />
                  <button type="button" className="small" id="sample" onClick={handleSample}>
                    Use the sample calendar
                  </button>
                </p>
                <label className="note" htmlFor="paste">
                  Or paste the calendar&apos;s text
                </label>
                <textarea
                  id="paste"
                  ref={pasteRef}
                  rows={4}
                  spellCheck={false}
                  placeholder="BEGIN:VCALENDAR…"
                />
                <p className="actions">
                  <button type="button" className="small" id="read" onClick={handleReadPaste}>
                    Read the pasted text
                  </button>
                </p>
              </div>
            </section>

            <section id="report" ref={reportRef}>
              {notCalendar ? (
                <>
                  <h2>2. What was found</h2>
                  <p className="error" role="alert" id="not-calendar">
                    <b>This is not a calendar file.</b>{" "}
                    {fileLabel.charAt(0).toUpperCase() + fileLabel.slice(1)} has no BEGIN:VCALENDAR
                    line, which every calendar export (.ics) has. Export the calendar from your
                    calendar app as an .ics file and choose that file.
                  </p>
                </>
              ) : parseError ? (
                <>
                  <h2>2. What was found</h2>
                  <p className="error" role="alert">
                    This does not read as an iCalendar file: {parseError}
                  </p>
                </>
              ) : reportView ? (
                <>
                  <h2>2. What was found</h2>
                  <ul className="dense">
                    <li>
                      {plural(reportView.r.events, "event")} in {fileLabel}.
                    </li>
                    <li>
                      <b>{plural(reportView.r.matchedEvents, "event")} used</b>
                      {reportView.tickedEvents
                        ? ` (${num.format(reportView.tickedEvents)} of them because you ticked their title)`
                        : ""}
                      , covering <b>{plural(reportView.r.bleedingDays, "bleeding day")}</b>
                      {reportView.states.size
                        ? ` (${[...reportView.states].map(([k, n]) => `${k} ${n}`).join(", ")})`
                        : ""}
                      .
                    </li>
                    {reportView.r.outsideWindow ? (
                      <li>
                        {plural(reportView.r.outsideWindow, "day")}{" "}
                        {reportView.r.outsideWindow === 1 ? "falls" : "fall"} outside the window
                        chosen below and {reportView.r.outsideWindow === 1 ? "is" : "are"} left out.
                      </li>
                    ) : null}
                    <li>
                      {plural(reportView.r.skipped.length, "event")} skipped with a reason
                      {reportView.r.skipped.length ? " (listed below)" : ""};{" "}
                      {plural(reportView.notUsed, "event")} not used because the title does not
                      match{reportView.notUsed ? " (listed below)" : ""}.
                    </li>
                  </ul>

                  {reportView.r.skipped.length > 0 ? (
                    <>
                      <h3>Skipped, with the reason</h3>
                      <div className="tablewrap">
                        <table className="skipped">
                          <thead>
                            <tr>
                              <th>Event title</th>
                              <th>Why it was not used</th>
                            </tr>
                          </thead>
                          <tbody>
                            {reportView.r.skipped.map((s, idx) => (
                              <tr key={`${s.summary}-${s.reason}-${idx}`}>
                                <td>{s.summary || "(no title)"}</td>
                                <td>{s.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : null}

                  {reportView.choices.length > 0 ? (
                    <>
                      <h3>Not used: titles the rule does not match</h3>
                      <p className="note">
                        Tick a title to count its events as bleeding days (amount not recorded), for
                        example a period word in another language.
                      </p>
                      <div className="tablewrap">
                        <table className="skipped" id="ignored">
                          <thead>
                            <tr>
                              <th>Count as bleeding</th>
                              <th>Event title</th>
                              <th className="n">Events</th>
                              <th>Why it was not used</th>
                            </tr>
                          </thead>
                          <tbody>
                            {reportView.choices.map((u, i) => (
                              <tr key={u.title}>
                                <td>
                                  <input
                                    type="checkbox"
                                    id={`tick-${i}`}
                                    data-tick={u.title}
                                    checked={u.on}
                                    onChange={() => handleToggleTick(u.title)}
                                  />
                                </td>
                                <td data-label="Title">
                                  <label htmlFor={`tick-${i}`}>
                                    {u.title || "(no title)"}
                                    <span className="sr">: count as bleeding days</span>
                                  </label>
                                </td>
                                <td className="n" data-label="Events">
                                  {num.format(u.events)}
                                </td>
                                <td data-label="Why">
                                  {u.on ? "you ticked it: counted as bleeding days" : u.reason}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  ) : null}

                  {reportView.r.merged.length > 0 ? (
                    <p className="note">
                      On {reportView.r.merged.length} day{reportView.r.merged.length > 1 ? "s" : ""}{" "}
                      several events disagreed; the most specific was kept (
                      {reportView.r.merged
                        .slice(0, 3)
                        .map((x) => `${x.date}: ${x.kept}`)
                        .join(", ")}
                      {reportView.r.merged.length > 3 ? ", …" : ""}).
                    </p>
                  ) : null}

                  <p className="note">
                    A calendar holds only the days something was entered. The record says nothing
                    about the other days: they are &quot;not recorded&quot;, not &quot;no
                    bleeding&quot;.
                  </p>
                </>
              ) : null}
            </section>

            <section id="settings">
              {current ? (
                current.report.bleedingDays || current.report.matchedEvents ? (
                  settingsSpan ? (
                    <>
                      <h2>3. The window</h2>
                      <div className="window-row">
                        <label>
                          First day{" "}
                          <input
                            type="date"
                            id="start"
                            value={settingsSpan.start}
                            onChange={(e) => setWindow(e.target.value, settingsSpan.end)}
                          />
                        </label>
                        <label>
                          Last day{" "}
                          <input
                            type="date"
                            id="end"
                            value={settingsSpan.end}
                            onChange={(e) => setWindow(settingsSpan.start, e.target.value)}
                          />
                        </label>
                      </div>
                      <p className="note">
                        {num.format(settingsSpan.days)} days. A record covers at most{" "}
                        {num.format(MAX_DAYS)} days.
                      </p>
                      <p className="actions">
                        <button type="button" className="primary" id="make" onClick={handleMake}>
                          Make the record and its card
                        </button>
                      </p>
                    </>
                  ) : null
                ) : (
                  <p className="notice">
                    {current.report.events
                      ? "No event title matched the rule, so there is no record to make yet. If a title above is about your periods, tick it."
                      : "The calendar has no events, so there is no record to make."}
                  </p>
                )
              ) : null}
            </section>

            <section id="result">
              {encodedCard.encodeError ? (
                <>
                  <h2>4. The record</h2>
                  <p className="error" role="alert">
                    {encodedCard.encodeError}
                  </p>
                </>
              ) : resultMeta ? (
                <>
                  <h2>4. The record</h2>
                  <div className="result">
                    <p className="big">
                      A card of <b id="card-bytes">{num.format(resultMeta.card.length)}</b> bytes
                      {resultMeta.qr
                        ? `, a Version ${resultMeta.qr.version} QR code`
                        : ", too large for any QR code"}
                      .
                    </p>
                    <p className="actions">
                      <a
                        className="button primary"
                        id="open"
                        href={`../../../view/#${SCHEME}${resultMeta.digits}`}
                      >
                        Open the record in the viewer
                      </a>
                    </p>
                    {resultMeta.qr ? (
                      <div
                        className="qr"
                        role="img"
                        aria-label={`QR code for the imported record, Version ${resultMeta.qr.version}`}
                      >
                        <QrSvg qr={resultMeta.qr} border={4} ariaHidden />
                      </div>
                    ) : null}
                    <p className="note">
                      The viewer opens the record from this card on this device and shows its QR
                      code, its FHIR Bundle and a link to copy. Nothing has been stored or sent.
                    </p>
                    <ShareCardActions
                      id="copy-link"
                      link={resultMeta.link}
                      digitsLength={resultMeta.digitsLength}
                      qr={resultMeta.qr}
                      caption={resultMeta.caption}
                      fileName={resultMeta.fileName}
                    />
                  </div>
                </>
              ) : null}
            </section>

            {bootError ? (
              <p className="error" role="alert">
                This page could not start: {bootError}
              </p>
            ) : null}
          </>
        )}
      </div>
    </SiteLayout>
  );
}
