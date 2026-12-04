// The page states import-ics.ts's title rule in words; these checks hold the words to the importer.
import { expect, test } from "bun:test";
import { defaultMatcher } from "../../codecs/cycle-year/import-ics.ts";
import { BLEEDING_WORDS, FLOW_WORDS, OTHER_PERIODS, SKIP_WORDS, SPOTTING_WORDS } from "./rule.ts";
import { unmatchedReason } from "./ignored.ts";

test("every bleeding word makes a bleeding day, in any letter case", () => {
  for (const w of BLEEDING_WORDS) for (const t of [w, w.toUpperCase(), `My ${w}`]) expect(defaultMatcher(t)).toEqual({ state: "bleeding" });
});
test("spotting words make a spotting day; heavy and light set the flow", () => {
  for (const w of SPOTTING_WORDS) expect(defaultMatcher(w)).toEqual({ state: "spotting" });
  expect(defaultMatcher(`${FLOW_WORDS.heavy[0]} period`)).toEqual({ state: "heavy" });
  expect(defaultMatcher(`${FLOW_WORDS.light[0]} period`)).toEqual({ state: "light" });
});
test("every skip word skips a title that has a bleeding word", () => {
  for (const w of SKIP_WORDS) {
    const t = w.includes("period") ? w : `period ${w}`;
    const v = defaultMatcher(t);
    expect(v && "skip" in v).toBe(true);
  }
  const q = defaultMatcher("period?");
  expect(q && "skip" in q).toBe(true);
});
test("period in another sense is not used, and the page names the reason", () => {
  for (const w of OTHER_PERIODS) {
    expect(defaultMatcher(`${w} period`)).toBeNull();
    expect(unmatchedReason(`${w} period`)).toContain("another sense");
  }
  expect(defaultMatcher("period 3")).toBeNull();
  expect(unmatchedReason("Regel")).toContain("no period");
  expect(unmatchedReason("")).toContain("no title");
});
