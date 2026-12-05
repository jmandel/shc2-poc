/**
 * calendar-sample.ts — a synthetic year of period tracking kept in a calendar
 * (Google Calendar export style), used to build persona (j) through import-ics.ts.
 * The same text is the fixture fixtures/ics/calendar-year.ics (a test checks they match).
 *
 * Content: all-day multi-day "Period" events about every 29 days, a few with
 * other spellings ("🩸", "period (heavy)", "on my period"), two "Spotting" days,
 * one period entered as a daily recurrence, one "Period due?" reminder, unrelated
 * events (dentist, a school "Period 3" class), and nothing at all from mid-June to
 * late August (the person stopped using the calendar for the summer).
 */

const fmt = (d: string) => d.replaceAll("-", "");
const add = (d: string, n: number) => { const x = new Date(d + "T00:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/** Period starts and lengths (days); the summer gap has none. */
const PERIODS: [string, number, string][] = [
  ["2026-01-03", 5, "Period"], ["2026-01-31", 5, "period"], ["2026-03-01", 6, "🩸"], ["2026-03-30", 5, "Period"],
  ["2026-04-28", 5, "period (heavy)"], ["2026-05-27", 4, "Period"],
  // no events 2026-06-12 .. 2026-08-27
  ["2026-08-29", 5, "on my period"], ["2026-09-27", 5, "Period"], ["2026-10-26", 6, "Period"], ["2026-11-24", 5, "Period"],
  ["2026-12-23", 5, "Period"],
];

function vevent(uid: string, lines: string[]): string {
  return ["BEGIN:VEVENT", `UID:${uid}@calendar.invalid`, "DTSTAMP:20261231T120000Z", ...lines, "END:VEVENT"].join("\r\n");
}

export function calendarYearIcs(): string {
  const events: string[] = [];
  PERIODS.forEach(([start, len, title], i) => {
    if (i === 3) {
      // one period entered as a repeating daily all-day event
      events.push(vevent(`p${i}`, [`DTSTART;VALUE=DATE:${fmt(start)}`, `DTEND;VALUE=DATE:${fmt(add(start, 1))}`, `RRULE:FREQ=DAILY;COUNT=${len}`, `SUMMARY:${title}`]));
    } else {
      events.push(vevent(`p${i}`, [`DTSTART;VALUE=DATE:${fmt(start)}`, `DTEND;VALUE=DATE:${fmt(add(start, len))}`, `SUMMARY:${title}`, "TRANSP:TRANSPARENT"]));
    }
  });
  events.push(vevent("s1", ["DTSTART;VALUE=DATE:20260216", "SUMMARY:Spotting"]));
  events.push(vevent("s2", ["DTSTART;VALUE=DATE:20261012", "SUMMARY:spotting"]));
  events.push(vevent("due1", ["DTSTART;VALUE=DATE:20260926", "SUMMARY:Period due?"]));
  events.push(vevent("dentist", ["DTSTART;TZID=America/Chicago:20260210T090000", "DTEND;TZID=America/Chicago:20260210T100000", "SUMMARY:Dentist"]));
  events.push(vevent("class", ["DTSTART;TZID=America/Chicago:20260915T101500", "DTEND;TZID=America/Chicago:20260915T110500", "RRULE:FREQ=WEEKLY;COUNT=12", "SUMMARY:Period 3 - Biology"]));
  return ["BEGIN:VCALENDAR", "PRODID:-//Google Inc//Google Calendar 70.9054//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Me", "X-WR-TIMEZONE:America/Chicago", ...events, "END:VCALENDAR", ""].join("\r\n");
}

export const CALENDAR_YEAR_ICS = calendarYearIcs();

/** Bleeding entries corresponding to CALENDAR_YEAR_ICS (sorted by date). */
export const CALENDAR_YEAR_BLEEDING: { date: string; value: "bleeding" | "heavy" | "spotting" }[] = (() => {
  const out: { date: string; value: "bleeding" | "heavy" | "spotting" }[] = [];
  for (const [start, len, title] of PERIODS) {
    const value = /heavy/i.test(title) ? "heavy" : "bleeding";
    for (let i = 0; i < len; i++) out.push({ date: add(start, i), value });
  }
  out.push({ date: "2026-02-16", value: "spotting" }, { date: "2026-10-12", value: "spotting" });
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
})();
