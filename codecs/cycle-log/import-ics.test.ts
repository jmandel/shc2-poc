import { describe, expect, test } from "bun:test";
import { importIcs, defaultMatcher, TITLE_WORDS } from "./import-ics.ts";
import { MAX_DAYS, datedSpan, errors, type CycleLog } from "./model-lib.ts";
import { fromBundle, stringify, toBundle } from "./to-bundle.ts";

const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/ics/${name}.ics`).text();
/** "YYYY-MM-DD=state" for every recorded day. */
const days = (m: CycleLog) =>
  [...(m.bleeding ?? [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((e) => `${e.date}=${e.value}`);
const vevent = (lines: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:t\r\n${lines.trim().split("\n").join("\r\n")}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

describe("ICS import: fixtures", () => {
  test("Google-style all-day calendar: multi-day events, spotting, emoji, predictions and unrelated events", async () => {
    const { model, report } = importIcs(await fixture("google-all-day"));
    expect(datedSpan(model)?.start).toBe("2026-01-04");
    expect(days(model)).toEqual([
      "2026-01-04=bleeding", "2026-01-05=bleeding", "2026-01-06=bleeding", "2026-01-07=bleeding", "2026-01-08=bleeding",
      "2026-02-01=heavy", "2026-02-02=heavy", "2026-02-03=heavy", "2026-02-04=heavy", "2026-02-05=heavy",
      "2026-02-17=spotting",
      "2026-03-03=bleeding", "2026-03-04=bleeding", "2026-03-05=bleeding", "2026-03-06=bleeding",
      "2026-03-31=bleeding", "2026-04-01=bleeding", "2026-04-02=bleeding", "2026-04-03=bleeding", "2026-04-04=bleeding",
    ]);
    expect(report.skipped.map((s) => s.summary)).toEqual(["Period due?"]); // "Period 2 - chemistry" and "Tom's birthday" are unrelated, not skipped
    // unrelated titles are listed with the reason, so a page needs no copy of the rule
    expect(report.unmatched.map((u) => [u.summary, u.reason])).toEqual(expect.arrayContaining([
      ["Period 2 - chemistry (sub)", expect.stringMatching(/another sense/)], ["Tom's birthday", expect.stringMatching(/no bleeding word/)]]));
    expect(report.problems).toEqual([]);
  });
  test("timed events: TZID, UTC, daily RRULE with COUNT, EXDATE, an override, cancelled and unsupported events", async () => {
    const { model, report } = importIcs(await fixture("timed-recurring"));
    expect(days(model)).toEqual([
      "2026-05-12=bleeding", "2026-05-13=bleeding", // 14th excluded (EXDATE)
      "2026-05-15=light", // override replaces the 15th's occurrence
      "2026-05-16=bleeding",
      "2026-06-09=bleeding", "2026-06-10=bleeding", // 23:00Z–01:00Z read in UTC (no calendar zone)
      "2026-06-11=bleeding", // 22:00–00:00 local does not add the 12th
      "2026-07-01=bleeding", // unsupported MONTHLY rule: first occurrence only, reported
    ]);
    expect(report.skipped.map((s) => s.reason).join("\n")).toMatch(/cancelled[\s\S]*not supported/);
    expect(report.problems).toEqual([]);
  });
  test("the same UTC event read in Berlin time falls on one local day", async () => {
    const { model } = importIcs(await fixture("timed-recurring"), { timeZone: "Europe/Berlin" });
    expect(days(model)).toContain("2026-06-10=bleeding");
    expect(days(model)).not.toContain("2026-06-09=bleeding");
  });
  test("Apple-style: folded lines, escapes, DURATION, UNTIL with EXDATE, weekly COUNT, unknown zone, negation", async () => {
    const { model, report } = importIcs(await fixture("apple-folded"));
    expect(days(model)).toEqual([
      "2026-08-03=bleeding", "2026-08-04=bleeding", "2026-08-05=bleeding", "2026-08-06=bleeding", // DURATION:P4D
      "2026-09-01=bleeding", "2026-09-02=bleeding", "2026-09-04=bleeding", // folded "On my period", UNTIL 4th, EXDATE 3rd
      "2026-09-28=spotting", "2026-10-05=spotting", // weekly, COUNT=2
    ]);
    expect(report.skipped.map((s) => s.reason)).toEqual([expect.stringMatching(/unknown time zone/), expect.stringMatching(/prediction, reminder, negation/)]);
  });
});

describe("ICS import: guarantees", () => {
  test("no explicit negatives, nothing but bleeding, valid, and representable", async () => {
    for (const f of ["google-all-day", "timed-recurring", "apple-folded"]) {
      const { model } = importIcs(await fixture(f));
      expect((model.bleeding ?? []).every((e) => e.value !== "no-bleeding" && e.value !== "flow-none")).toBe(true);
      expect(model.symptoms).toBeUndefined();
      expect(model.intervals).toBeUndefined();
      expect(errors(model)).toEqual([]);
      expect(fromBundle(JSON.parse(stringify(toBundle(model))))).toEqual(model);
    }
  });
  test("a chosen window clips events and counts what fell outside", async () => {
    const { model, report } = importIcs(await fixture("google-all-day"), { window: { start: "2026-02-01", days: 28 } });
    expect(datedSpan(model)).toEqual({ start: "2026-02-01", end: "2026-02-17", days: 17 });
    expect(days(model)).toEqual(["2026-02-01=heavy", "2026-02-02=heavy", "2026-02-03=heavy", "2026-02-04=heavy", "2026-02-05=heavy", "2026-02-17=spotting"]);
    expect(report.outsideWindow).toBe(14);
    const byEnd = importIcs(await fixture("google-all-day"), { window: { start: "2026-02-01", end: "2026-02-28" } });
    expect(days(byEnd.model)).toEqual(days(model));
  });
  test("a caller-supplied matcher replaces the default", async () => {
    const { model } = importIcs(await fixture("google-all-day"), { match: (s) => (s === "🩸" ? { state: "moderate" } : null) });
    expect(days(model)).toEqual(["2026-03-03=moderate", "2026-03-04=moderate", "2026-03-05=moderate", "2026-03-06=moderate"]);
  });
  test("overlapping events keep the most specific state and are reported", () => {
    const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART;VALUE=DATE:20260105\r\nDTEND;VALUE=DATE:20260108\r\nSUMMARY:period\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:b\r\nDTSTART;VALUE=DATE:20260106\r\nSUMMARY:spotting\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:c\r\nDTSTART;VALUE=DATE:20260107\r\nSUMMARY:heavy period\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    const { model, report } = importIcs(ics);
    expect(days(model)).toEqual(["2026-01-05=bleeding", "2026-01-06=bleeding", "2026-01-07=heavy"]);
    expect(report.merged.map((x) => x.date)).toEqual(["2026-01-06", "2026-01-07"]);
  });
  test("open-ended daily recurrence is bounded by the window and reported", () => {
    const { model, report } = importIcs(vevent("DTSTART;VALUE=DATE:20260110\nRRULE:FREQ=DAILY\nSUMMARY:period"), { window: { start: "2026-01-01", days: 15 } });
    expect(days(model).length).toBe(6);
    expect(report.skipped[0].reason).toMatch(/open-ended/);
  });
  test("a long span is capped at MAX_DAYS (10,000 days), keeping the latest", () => {
    const { model, report } = importIcs(vevent("DTSTART;VALUE=DATE:20000101\nDTEND;VALUE=DATE:20000103\nSUMMARY:period") +
      vevent("DTSTART;VALUE=DATE:20300101\nSUMMARY:period"));
    expect(datedSpan(model)!.days).toBeLessThanOrEqual(MAX_DAYS);
    expect(report.outsideWindow).toBe(2);
    expect(days(model)).toEqual(["2030-01-01=bleeding"]);
    expect(errors(model)).toEqual([]);
  });
  test("an empty or unrelated calendar gives an empty valid model", () => {
    const { model, report } = importIcs(vevent("DTSTART;VALUE=DATE:20260110\nSUMMARY:Dentist"));
    expect(model.bleeding).toBeUndefined();
    expect(report.matchedEvents).toBe(0);
    expect(errors(model)).toEqual([]);
  });
});

describe("ICS import: default matcher", () => {
  const cases: [string, string | null][] = [
    ["Period", "bleeding"], ["period day 2", "bleeding"], ["🩸", "bleeding"], ["Menstruation", "bleeding"], ["on my period", "bleeding"],
    ["Spotting", "spotting"], ["heavy flow period", "heavy"], ["Period (light)", "light"],
    ["Period due", "skip"], ["Period late?", "skip"], ["no period", "skip"], ["Start pill pack (period expected)", "skip"], ["Fertile window", null],
    ["Period 3 - History", null], ["Grace period ends", null], ["Tom's birthday", null], ["Nosebleed", null], ["Dentist", null],
  ];
  for (const [title, want] of cases) {
    test(`${JSON.stringify(title)} → ${want}`, () => {
      const r = defaultMatcher(title);
      expect(r == null || "none" in r ? null : "skip" in r ? "skip" : r.state).toBe(want);
    });
  }
});

describe("the title rule as data", () => {
  test("TITLE_WORDS drive the default matcher", () => {
    expect(TITLE_WORDS.bleeding).toContain("period");
    for (const w of TITLE_WORDS.bleeding) expect(defaultMatcher(`My ${w}`)).toEqual({ state: "bleeding" });
    for (const w of TITLE_WORDS.notARecord) expect("skip" in (defaultMatcher(`period ${w}`) ?? {})).toBe(true);
    for (const w of TITLE_WORDS.otherPeriod) expect(defaultMatcher(`${w} period`)).toEqual({ none: expect.any(String) });
    expect(defaultMatcher("Dentist")).toEqual({ none: "the title has no bleeding word" });
  });
});
