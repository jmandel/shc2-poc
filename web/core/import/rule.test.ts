// The page states import-ics.ts's title rule from the importer's own words; ticking a title counts it.
import { expect, test } from "bun:test";
import { importIcs, TITLE_WORDS } from "../../../codecs/cycle-log/import-ics.ts";
import { ruleText } from "./rule.ts";
import { unmatchedTitles, watchingMatcher } from "./ignored.ts";

test("the rule on the page names every word the importer reads", () => {
  const text = ruleText().join(" ");
  for (const ws of Object.values(TITLE_WORDS)) {
    for (const w of ws) expect(text).toContain(`“${w}”`);
  }
});

test("a ticked title is counted as bleeding days; the others are listed with the importer's reason", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...[
      ["1", "20260105", "Regel"],
      ["2", "20260110", "Dentist"],
      ["3", "20260202", "Period"],
    ].flatMap(([uid, d, t]) => [
      "BEGIN:VEVENT",
      `UID:${uid}@t`,
      `DTSTART;VALUE=DATE:${d}`,
      `SUMMARY:${t}`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");
  const w = watchingMatcher(new Set(["Regel"]));
  const { report } = importIcs(ics, { match: w.match });
  expect(w.ticked().map((u) => [u.title, u.events])).toEqual([["Regel", 1]]);
  expect(report.bleedingDays).toBe(2);
  const left = unmatchedTitles(report);
  expect(left.map((u) => u.title)).toEqual(["Dentist"]);
  expect(left[0]!.reason.length).toBeGreaterThan(5);
});
