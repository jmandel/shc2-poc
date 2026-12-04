// The events importIcs does not use and does not report (titles its matcher returns null for), seen by
// wrapping the matcher it is given; and the person's own choice of titles to count as bleeding days.
// import-ics.ts is not changed: everything here goes through its `match` option. No DOM.

import { defaultMatcher, type Matcher } from "../../codecs/cycle-year/import-ics.ts";

/** Why defaultMatcher returned null for a title. It returns null only for a title without a bleeding or
 * spotting word, or for "period" in another sense (a number after it, a billing or class period…). */
export function unmatchedReason(title: string): string {
  if (!title.trim()) return "no title";
  if (/\bperiods?\b/i.test(title)) return "“period” in another sense (a number after it, or a class, billing, grace or similar period)";
  return "no period, bleeding or spotting word in the title";
}

export interface Unmatched { title: string; events: number; reason: string }

/**
 * A matcher that counts the titles defaultMatcher leaves out, and reads the titles the person ticked as
 * bleeding days (amount not recorded). Titles are compared trimmed; the first spelling seen is shown.
 */
export function watchingMatcher(ticked: Set<string>): { match: Matcher; unmatched: () => Unmatched[]; ticked: () => Unmatched[] } {
  const seen = new Map<string, Unmatched>();
  const chosen = new Map<string, Unmatched>();
  const match: Matcher = (summary) => {
    const v = defaultMatcher(summary);
    if (v) return v;
    const key = summary.trim();
    if (ticked.has(key)) {
      const c = chosen.get(key) ?? { title: key, events: 0, reason: "ticked as a bleeding day" };
      c.events++;
      chosen.set(key, c);
      return { state: "bleeding" };
    }
    const u = seen.get(key) ?? { title: key, events: 0, reason: unmatchedReason(key) };
    u.events++;
    seen.set(key, u);
    return null;
  };
  const sorted = (m: Map<string, Unmatched>) => [...m.values()].sort((a, b) => b.events - a.events || a.title.localeCompare(b.title));
  return { match, unmatched: () => sorted(seen), ticked: () => sorted(chosen) };
}

/** A calendar export has a BEGIN:VCALENDAR line; a file without one is not a calendar file. */
export const looksLikeCalendar = (text: string) => /^[ \t]*BEGIN:VCALENDAR[ \t]*\r?$/im.test(text);
