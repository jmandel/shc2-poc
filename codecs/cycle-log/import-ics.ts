/**
 * import-ics.ts — turn an iCalendar (.ics) export (Google Calendar, Apple
 * Calendar, Outlook) into a cycle-log model containing only bleeding days.
 *
 *   importIcs(text, options?) → { model, report }
 *
 * - A calendar records only positives: the model gets bleeding states on the
 *   days an event covers and NOTHING else (no "no bleeding", no other series).
 * - Events: all-day (DATE) and timed (DATE-TIME: UTC, TZID or floating),
 *   multi-day spans (DTEND exclusive, or DURATION), RRULE FREQ=DAILY|WEEKLY with
 *   INTERVAL/COUNT/UNTIL (no BY* parts), EXDATE, RECURRENCE-ID overrides,
 *   STATUS:CANCELLED. Anything else is reported, never guessed.
 * - Day attribution: an all-day event covers its calendar dates exactly (no time
 *   zone involved). A timed event covers every local date from its start to its
 *   end (an end at exactly 00:00 does not add that day). Local means the event's
 *   TZID, or for UTC/floating times the `timeZone` option (default: the
 *   calendar's X-WR-TIMEZONE, else UTC).
 * - Titles are classified by `match` (default `defaultMatcher`): bleeding,
 *   spotting, or a flow level; titles that read as predictions, reminders or
 *   negations ("period due", "no period", "late?") are skipped with a reason.
 * - The result passes validate(); everything skipped is listed in `report`.
 */
import { MAX_DATE, MAX_DAYS, MIN_DATE, addDays, dayDiff, emptyModel, isDate, validate, type Bleeding, type CycleLog, type ObservationEntry, type Problem } from "./model-lib.ts";

export type PositiveBleeding = Exclude<Bleeding, "no-bleeding" | "flow-none">;
/**
 * A title's verdict: a bleeding state; skipped with a reason (about cycles, but not a
 * recorded bleeding day); unrelated with a reason (`none`); or null (unrelated).
 */
export type Match = { state: PositiveBleeding } | { skip: string } | { none: string } | null;
export type Matcher = (summary: string) => Match;

export interface ImportOptions {
  /** Title classifier; return null for unrelated events. */
  match?: Matcher;
  /** Optional explicit date range (`{ start, end }` or `{ start, days }`). Default: all matched days, capped to the latest 10,000 days. */
  window?: { start: string; end: string } | { start: string; days: number };
  /** IANA zone for UTC and floating times. Default: X-WR-TIMEZONE, else "UTC". */
  timeZone?: string;
}

export interface Skipped { uid: string; summary: string; reason: string }
/** An event whose title the matcher did not read as bleeding (`reason` says why). */
export interface Unmatched { uid: string; summary: string; reason: string }
export interface ImportReport {
  events: number;
  matchedEvents: number;
  occurrences: number;
  bleedingDays: number;
  outsideWindow: number;
  skipped: Skipped[];
  /** Events whose titles are not about bleeding: not imported, listed so a page can show them. */
  unmatched: Unmatched[];
  /** Days where several matched events disagreed; the most specific state was kept. */
  merged: { date: string; states: PositiveBleeding[]; kept: PositiveBleeding }[];
  problems: Problem[];
}

/* ------------------------------------------------------------------ */
/* Title classification                                                */
/* ------------------------------------------------------------------ */

/**
 * The words the default matcher reads in a title (whole words, any case). Exported so
 * a page can show or explain the rule without keeping its own copy.
 */
export const TITLE_WORDS = {
  /** A bleeding day. */
  bleeding: ["period", "periods", "menses", "menstruation", "menstrual", "bleeding", "bleed", "on my period", "aunt flo", "time of the month"],
  /** Also a bleeding day, anywhere in the title. */
  bleedingSymbols: ["🩸"],
  /** Bleeding words that "period" in another sense cannot outweigh. */
  unambiguous: ["menses", "menstruation", "menstrual", "bleeding", "bleed"],
  spotting: ["spotting", "spot"],
  heavy: ["heavy", "very heavy"],
  light: ["light"],
  /** A prediction, reminder, negation or other cycle event, not a recorded bleeding day (a "?" anywhere also). */
  notARecord: ["due", "expected", "predict", "predicted", "prediction", "forecast", "reminder", "remind", "late", "missed", "start pill", "pill",
    "ovulation", "fertile", "pms", "no period", "not on", "period app", "period tracker"],
  /** "<word> period" in another sense (also "period" followed by a number, as in "Period 2"). */
  otherPeriod: ["free", "grace", "trial", "reporting", "billing", "pay", "notice", "waiting", "study", "lunch", "class"],
} as const;
const reEsc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = (ws: readonly string[]) => new RegExp(`\\b(${ws.map(reEsc).join("|")})\\b`, "i");
const NOT_A_RECORD = new RegExp(`${words(TITLE_WORDS.notARecord).source}|\\?`, "i");
const SPOTTING = words(TITLE_WORDS.spotting);
const HEAVY = words(TITLE_WORDS.heavy);
const LIGHT = words(TITLE_WORDS.light);
const BLEEDING = new RegExp(`${words(TITLE_WORDS.bleeding).source}|${TITLE_WORDS.bleedingSymbols.join("|")}`, "iu");
const UNAMBIGUOUS = new RegExp(`${words(TITLE_WORDS.unambiguous).source}|${TITLE_WORDS.bleedingSymbols.join("|")}`, "iu");
/** "period" in other senses: class periods, billing and grace periods. */
const OTHER_PERIOD = new RegExp(`\\bperiod\\s*\\d|\\b(${TITLE_WORDS.otherPeriod.map(reEsc).join("|")})\\s+period\\b`, "i");

/**
 * Default matcher. Titles about predictions, reminders, negations or other cycle
 * events are skipped; spotting → "spotting"; "heavy"/"light" with a bleeding word
 * → that flow; any other bleeding word → "bleeding" (bleeding, flow not recorded).
 */
export const defaultMatcher: Matcher = (summary) => {
  const s = summary.trim();
  if (!s) return { none: "the event has no title" };
  const isSpotting = SPOTTING.test(s), isBleeding = BLEEDING.test(s);
  if (!isSpotting && !isBleeding) return { none: "the title has no bleeding word" };
  if (!isSpotting && OTHER_PERIOD.test(s) && !UNAMBIGUOUS.test(s)) return { none: "\"period\" in another sense (a numbered, class, billing or similar period)" };
  if (NOT_A_RECORD.test(s)) return { skip: "title reads as a prediction, reminder, negation or other cycle event, not a recorded bleeding day" };
  if (isSpotting) return { state: "spotting" };
  if (HEAVY.test(s)) return { state: "heavy" };
  if (LIGHT.test(s)) return { state: "light" };
  return { state: "bleeding" };
};

/** Most specific wins when several events cover one day. */
const PRECEDENCE: PositiveBleeding[] = ["heavy", "moderate", "light", "bleeding", "spotting"];

/* ------------------------------------------------------------------ */
/* iCalendar parsing                                                   */
/* ------------------------------------------------------------------ */

interface Prop { name: string; params: Record<string, string>; value: string }
interface VEvent { props: Prop[] }

function unfold(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter((l) => l.length);
}

function parseLine(line: string): Prop | null {
  // name *(;param=value) : value — values may contain ':' and quoted params may contain ';' or ':'
  let i = 0, inQuote = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ":" && !inQuote) break;
  }
  if (i >= line.length) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts: string[] = [];
  let cur = ""; inQuote = false;
  for (const c of head) {
    if (c === '"') { inQuote = !inQuote; continue; }
    if (c === ";" && !inQuote) { parts.push(cur); cur = ""; } else cur += c;
  }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) { const eq = p.indexOf("="); if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1); }
  return { name: parts[0].toUpperCase(), params, value };
}

const unescapeText = (v: string) => v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1");

function parseCalendar(text: string): { events: VEvent[]; calTz: string | null } {
  const events: VEvent[] = [];
  let calTz: string | null = null, cur: VEvent | null = null, depth = 0;
  for (const line of unfold(text)) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN") {
      if (p.value.toUpperCase() === "VEVENT" && depth === 0) { cur = { props: [] }; continue; }
      if (cur) depth++;
      continue;
    }
    if (p.name === "END") {
      if (p.value.toUpperCase() === "VEVENT" && depth === 0 && cur) { events.push(cur); cur = null; continue; }
      if (cur && depth > 0) depth--;
      continue;
    }
    if (cur && depth === 0) cur.props.push(p);
    else if (!cur && p.name === "X-WR-TIMEZONE") calTz = p.value.trim();
  }
  return { events, calTz };
}

/* ------------------------------------------------------------------ */
/* Dates and times                                                     */
/* ------------------------------------------------------------------ */

/** A start or end: either an all-day date, or a wall-clock time in a zone (or an instant in UTC). */
type When = { kind: "date"; date: string } | { kind: "time"; date: string; hms: string; tz: string | null; utc: boolean };

function parseWhen(p: Prop | undefined): When | null {
  if (!p) return null;
  const v = p.value.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m || p.params.VALUE === "DATE") {
    m = m ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) return null;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    return isDate(date) ? { kind: "date", date } : null;
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isDate(date)) return null;
  return { kind: "time", date, hms: `${m[4]}:${m[5]}:${m[6]}`, tz: m[7] ? null : (p.params.TZID ?? null), utc: !!m[7] };
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
/** Local calendar date and time of a UTC instant in `tz`. */
function localOf(instantMs: number, tz: string): { date: string; hms: string } {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }); fmtCache.set(tz, f); }
  const parts = Object.fromEntries(f.formatToParts(new Date(instantMs)).map((x) => [x.type, x.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hms: `${parts.hour}:${parts.minute}:${parts.second}` };
}

/** Local date and time of a When, in the zone where its date should be read. */
function localWhen(w: When, displayTz: string): { date: string; hms: string } {
  if (w.kind === "date") return { date: w.date, hms: "00:00:00" };
  if (w.utc) return localOf(Date.parse(`${w.date}T${w.hms}Z`), displayTz);
  return { date: w.date, hms: w.hms }; // TZID or floating: the wall clock is already local
}

const validZone = (tz: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

function parseDuration(v: string): { days: number; seconds: number } | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m || m[1] === "-") return null;
  return { days: 7 * +(m[2] ?? 0) + +(m[3] ?? 0), seconds: 3600 * +(m[4] ?? 0) + 60 * +(m[5] ?? 0) + +(m[6] ?? 0) };
}

/** The local dates an occurrence covers. */
function coveredDates(start: When, end: When | null, duration: { days: number; seconds: number } | null, tz: string): string[] {
  const s = localWhen(start, tz);
  let lastDate: string;
  if (start.kind === "date") {
    // all-day: DTEND exclusive; default one day
    let endExcl = end?.kind === "date" ? end.date : duration ? addDays(start.date, Math.max(1, duration.days)) : addDays(start.date, 1);
    if (dayDiff(start.date, endExcl) < 1) endExcl = addDays(start.date, 1);
    lastDate = addDays(endExcl, -1);
  } else {
    let e: { date: string; hms: string } | null = null;
    if (end && end.kind === "time") e = localWhen(end, tz);
    else if (duration) {
      const secs = duration.days * 86400 + duration.seconds;
      if (start.utc) e = localOf(Date.parse(`${start.date}T${start.hms}Z`) + secs * 1000, tz);
      else { // wall-clock arithmetic
        const t = Date.parse(`${start.date}T${start.hms}Z`) + secs * 1000;
        const iso = new Date(t).toISOString();
        e = { date: iso.slice(0, 10), hms: iso.slice(11, 19) };
      }
    }
    lastDate = !e || e.date < s.date ? s.date : e.hms === "00:00:00" && e.date > s.date ? addDays(e.date, -1) : e.date;
  }
  const out: string[] = [];
  for (let d = s.date; d <= lastDate && out.length <= MAX_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
}

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

export function importIcs(text: string, options: ImportOptions = {}): { model: CycleLog; report: ImportReport } {
  const match = options.match ?? defaultMatcher;
  const { events, calTz } = parseCalendar(text);
  const tz = options.timeZone ?? (calTz && validZone(calTz) ? calTz : "UTC");
  const report: ImportReport = { events: events.length, matchedEvents: 0, occurrences: 0, bleedingDays: 0, outsideWindow: 0, skipped: [], unmatched: [], merged: [], problems: [] };
  const byDate = new Map<string, PositiveBleeding[]>();
  const get = (e: VEvent, n: string) => e.props.find((p) => p.name === n);
  const all = (e: VEvent, n: string) => e.props.filter((p) => p.name === n);

  const winEnd = options.window ? ("end" in options.window ? options.window.end : addDays(options.window.start, options.window.days - 1)) : null;

  // RECURRENCE-ID overrides: remove the overridden occurrence from its master (by UID + local date)
  const overridden = new Map<string, Set<string>>();
  for (const e of events) {
    const rid = parseWhen(get(e, "RECURRENCE-ID")), uid = get(e, "UID")?.value ?? "";
    if (rid) { const set = overridden.get(uid) ?? new Set(); set.add(localWhen(rid, tz).date); overridden.set(uid, set); }
  }

  for (const e of events) {
    const uid = get(e, "UID")?.value ?? "(no UID)";
    const summary = unescapeText(get(e, "SUMMARY")?.value ?? "");
    const skip = (reason: string) => report.skipped.push({ uid, summary, reason });
    const verdict = match(summary);
    if (!verdict || "none" in verdict) { report.unmatched.push({ uid, summary, reason: verdict?.none ?? "the matcher did not read the title as bleeding" }); continue; }
    if ("skip" in verdict) { skip(verdict.skip); continue; }
    if ((get(e, "STATUS")?.value ?? "").toUpperCase() === "CANCELLED") { skip("event is cancelled"); continue; }
    const start = parseWhen(get(e, "DTSTART"));
    if (!start) { skip("no usable DTSTART"); continue; }
    if (start.kind === "time" && start.tz && !validZone(start.tz)) { skip(`unknown time zone ${start.tz}`); continue; }
    const end = parseWhen(get(e, "DTEND"));
    const durProp = get(e, "DURATION");
    const duration = durProp ? parseDuration(durProp.value) : null;
    if (durProp && !duration) { skip(`unsupported DURATION ${durProp.value}`); continue; }
    report.matchedEvents++;

    // occurrence starts (as Whens shifted by whole days)
    const shift = (w: When, days: number): When => ({ ...w, date: addDays(w.date, days) });
    const starts: When[] = [];
    const rruleProp = get(e, "RRULE");
    const exdates = new Set(all(e, "EXDATE").flatMap((p) => p.value.split(",").map((v) => parseWhen({ ...p, value: v }))).filter((w): w is When => !!w).map((w) => localWhen(w, tz).date));
    const over = get(e, "RECURRENCE-ID") ? new Set<string>() : overridden.get(uid) ?? new Set<string>();
    if (rruleProp) {
      const r = Object.fromEntries(rruleProp.value.split(";").map((kv) => kv.split("=")).map(([k, v]) => [k.toUpperCase(), v]));
      const freq = r.FREQ, interval = r.INTERVAL ? +r.INTERVAL : 1;
      const unsupported = Object.keys(r).filter((k) => !["FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST"].includes(k));
      if ((freq !== "DAILY" && freq !== "WEEKLY") || unsupported.length || !(interval >= 1) || (r.COUNT && r.UNTIL)) {
        skip(`recurrence ${rruleProp.value} is not supported (only FREQ=DAILY|WEEKLY with INTERVAL, COUNT or UNTIL); only the first occurrence was imported`);
        starts.push(start);
      } else {
        const step = (freq === "WEEKLY" ? 7 : 1) * interval;
        const count = r.COUNT ? Math.min(+r.COUNT, 5000) : Infinity;
        const until = r.UNTIL ? parseWhen({ name: "UNTIL", params: {}, value: r.UNTIL }) : null;
        const untilDate = until ? localWhen(until, tz).date : null;
        const hardStop = winEnd ? addDays(winEnd, 2) : addDays(start.date, 3650);
        for (let k = 0, n = 0; n < count; k++) {
          const w = shift(start, k * step);
          if (untilDate && localWhen(w, tz).date > untilDate) break;
          if (w.date > hardStop) break;
          n++;
          starts.push(w);
        }
        if (!r.COUNT && !r.UNTIL) skip(`open-ended recurrence: expanded only up to ${options.window ? "the end of the window" : "ten years"}`);
      }
    } else starts.push(start);

    for (const s of starts) {
      const occDate = localWhen(s, tz).date;
      if (exdates.has(occDate) || over.has(occDate)) continue;
      report.occurrences++;
      const delta = dayDiff(start.date, s.date);
      const e2 = end ? shift(end, delta) : null;
      for (const d of coveredDates(s, e2, duration, tz)) byDate.set(d, [...(byDate.get(d) ?? []), verdict.state]);
    }
  }

  // date range: optional caller window, else cap to latest MAX_DAYS within CalendarDate bounds
  const dates = [...byDate.keys()].sort();
  let start: string | null = null, end: string | null = null;
  if (options.window) {
    start = options.window.start;
    end = winEnd!;
  } else if (dates.length) {
    const validDates = dates.filter((d) => d >= MIN_DATE && d <= MAX_DATE);
    if (validDates.length) {
      end = validDates[validDates.length - 1];
      start = dayDiff(validDates[0], end) + 1 > MAX_DAYS ? addDays(end, -(MAX_DAYS - 1)) : validDates[0];
    }
  }
  const model = emptyModel();
  const bleeding: ObservationEntry<Bleeding>[] = [];
  for (const date of dates) {
    const states = byDate.get(date)!;
    if (date < MIN_DATE || date > MAX_DATE || (start != null && end != null && (date < start || date > end))) {
      report.outsideWindow++;
      continue;
    }
    const kept = PRECEDENCE.find((p) => states.includes(p))!;
    if (new Set(states).size > 1) report.merged.push({ date, states: [...new Set(states)], kept });
    bleeding.push({ date, value: kept });
    report.bleedingDays++;
  }
  if (bleeding.length) model.bleeding = bleeding;
  report.merged.sort((a, b) => (a.date < b.date ? -1 : 1));
  report.problems = validate(model);
  return { model, report };
}
