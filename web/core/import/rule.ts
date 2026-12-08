// The title-matching rule of codecs/cycle-log/import-ics.ts (defaultMatcher), stated for the page from the
// importer's own word lists (TITLE_WORDS), so the page keeps no copy of the rule.

import { TITLE_WORDS } from "../../../codecs/cycle-log/import-ics.ts";

const list = (xs: readonly string[]) => xs.map((x) => `“${x}”`).join(", ");

/** The rule in sentences, for the page. */
export function ruleText(): string[] {
  const w = TITLE_WORDS;
  return [
    `An event is used when its title has one of these words, in any letter case: ${list([...w.bleeding, ...w.bleedingSymbols])}. It is then a bleeding day; with ${list(w.heavy)} or ${list(w.light)} in the title, a heavy or light one. ${list(w.spotting)} make it a spotting day.`,
    `It is skipped, and listed with the reason, when the title also reads as a prediction, reminder, negation or another cycle event: ${list(w.notARecord)}, or a question mark.`,
    `"Period" does not count when a number follows it (a class "period 3") or when it is a ${list(w.otherPeriod)} period, unless the title also has ${list(w.unambiguous)}.`,
    `Only these English words are recognised. A title in another language, or with another word, is listed below as not used: tick it to count it as a bleeding day.`,
  ];
}
