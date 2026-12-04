// The title-matching rule of codecs/cycle-year/import-ics.ts (defaultMatcher), stated for the page.
// import-ics.ts keeps its word lists private, so they are written out here; rule.test.ts checks every
// word against defaultMatcher, so the page cannot drift from what the importer does.

/** Words that make a title count as a bleeding day (any letter case, whole words). */
export const BLEEDING_WORDS = ["period", "periods", "menses", "menstruation", "menstrual", "bleeding", "bleed", "on my period", "aunt flo", "time of the month", "🩸"];
export const SPOTTING_WORDS = ["spotting", "spot"];
/** Beside a bleeding word, these set the flow. */
export const FLOW_WORDS = { heavy: ["heavy"], light: ["light"] } as const;
/** A title with one of these is skipped as a prediction, reminder, negation or other cycle event. */
export const SKIP_WORDS = ["due", "expected", "predicted", "prediction", "forecast", "reminder", "remind", "late", "missed", "pill", "start pill", "ovulation", "fertile", "pms", "no period", "not on", "period app", "period tracker"];
/** "period" in these senses does not count, unless another bleeding word is in the title. */
export const OTHER_PERIODS = ["free", "grace", "trial", "reporting", "billing", "pay", "notice", "waiting", "study", "lunch", "class"];

const list = (xs: readonly string[]) => xs.map((x) => `“${x}”`).join(", ");

/** The rule in sentences, for the page. */
export function ruleText(): string[] {
  return [
    `An event is used when its title has one of these words, in any letter case: ${list(BLEEDING_WORDS)}. It is then a bleeding day; with ${list(FLOW_WORDS.heavy)} or ${list(FLOW_WORDS.light)} in the title, a heavy or light one. ${list(SPOTTING_WORDS)} make it a spotting day.`,
    `It is skipped, and listed with the reason, when the title also reads as a prediction, reminder, negation or another cycle event: ${list(SKIP_WORDS)}, or a question mark.`,
    `"Period" does not count when a number follows it (a class "period 3") or when it is a ${list(OTHER_PERIODS)} period.`,
    `Only these English words are recognised. A title in another language, or with another word, is listed below as not used: tick it to count it as a bleeding day.`,
  ];
}
