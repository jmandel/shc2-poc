// The person's own choice of titles to count as bleeding days, among those the importer does not use
// (its report lists them in `unmatched`, each with the reason), and the not-used titles grouped by title.
// Everything goes through importIcs's `match` option. No DOM.

import { defaultMatcher, type ImportReport, type Matcher } from "../../../codecs/cycle-log/import-ics.ts";

export interface Unmatched {
  title: string;
  events: number;
  reason: string;
}

/**
 * A matcher that reads the titles the person ticked as bleeding days (amount not recorded) and otherwise
 * matches as defaultMatcher does. Titles are compared trimmed; the first spelling seen is shown.
 */
export function watchingMatcher(ticked: Set<string>): { match: Matcher; ticked: () => Unmatched[] } {
  const chosen = new Map<string, Unmatched>();
  const match: Matcher = (summary) => {
    const v = defaultMatcher(summary);
    const key = summary.trim();
    if ((v == null || "none" in v) && ticked.has(key)) {
      const c = chosen.get(key) ?? { title: key, events: 0, reason: "ticked as a bleeding day" };
      c.events++;
      chosen.set(key, c);
      return { state: "bleeding" };
    }
    return v;
  };
  return { match, ticked: () => sorted(chosen) };
}

const sorted = (m: Map<string, Unmatched>) =>
  [...m.values()].sort((a, b) => b.events - a.events || a.title.localeCompare(b.title));

/** The importer's not-used events, one row per title with its reason and number of events. */
export function unmatchedTitles(report: ImportReport): Unmatched[] {
  const by = new Map<string, Unmatched>();
  for (const u of report.unmatched) {
    const key = u.summary.trim();
    const x = by.get(key) ?? { title: key, events: 0, reason: u.reason };
    x.events++;
    by.set(key, x);
  }
  return sorted(by);
}

/** A calendar export has a BEGIN:VCALENDAR line; a file without one is not a calendar file. */
export const looksLikeCalendar = (text: string) => /^[ \t]*BEGIN:VCALENDAR[ \t]*\r?$/im.test(text);
