/**
 * The inspector's plain-language wording for prior fields, kept in one place and written from
 * spec/fhir-codec/SPEC.md §3.4, which defines them.
 */

/** `presence_p0` values are the starting probability that the element is absent, in 1/65536ths. */
const P0_SCALE = 65536;
const present = (p0: number) => 1 - p0 / P0_SCALE;

/** `calendar_grid` / cohort settings, named for people (§3.4 `calendar_grid`). */
const CALENDAR_SETTING: Record<string, string> = {
  enabled: "calendar coding allowed (encoder)",
  max_span_days: "longest span, days (encoder)",
  periodic_lag: "repeats every (days)",
  periodic_window: "give or take (days)",
  cond_on_cohort: "also follows",
  daily_set_mode: "day-by-day sets",
  kt_init: "starting counts",
};

export const PRIOR_TEXT = {
  presence: {
    title: "How often fields are filled in",
    note:
      "The coder's starting guess, per field, that resources of a type have it (for a group of several, that at least one does), " +
      "before it has seen anything on this card; after that it learns from the card. Fields a profile closes off start near 0%.",
    /** `any:{T}.{e}` (the default reading, above) or `p:{T}.{e}` (a single resource, or every one of a group). */
    key(k: string): { field: string; scope?: string } {
      if (k.startsWith("any:")) return { field: k.slice(4) };
      if (k.startsWith("p:")) return { field: k.slice(2), scope: "a single one, or every one of a group" };
      return { field: k };
    },
    share: present,
    label: (p0: number) => `${Math.round(present(p0) * 100)}%`,
  },
  enums: {
    title: "Usual values",
    note:
      "Starting frequencies for coded fields bound to a value set. Values not listed start at the lowest weight, and a value " +
      "outside the value set is still possible: it is spelled out.",
  },
  numeric: {
    title: "Number ranges",
    note: "Listed in this piece but not read by the current coder: they change nothing on a card.",
  },
  hot: {
    title: "Most used codes",
    note:
      "Codes this kind of record uses most. Each costs one bit plus its place in this list, instead of its place among every code " +
      "of the system, so the list's order is part of the coding.",
  },
  calendar: {
    title: "Day-by-day series",
    note:
      "For logs coded as a calendar: whether each day has an entry is predicted from the day before, from about one period " +
      "earlier, and optionally from another series on the same day.",
    setting: (k: string) => CALENDAR_SETTING[k] ?? k.replace(/_/g, " "),
  },
  series: {
    title: "Series predicted from others",
    note:
      "A number series that is mostly a fixed sum of earlier ones (ECG lead III is lead II minus lead I) is sent as the difference " +
      "from that prediction. The card names the predictor by its place in this list.",
    formula(sp: { terms: [number, number][]; divisor: number }): string {
      const ref = (r: number) => (r >= 0 ? `series ${r}` : r === -1 ? "the latest series" : `the series ${-r} back`);
      const t = sp.terms
        .map(([r, w], i) => `${i === 0 ? (w < 0 ? "−" : "") : w < 0 ? " − " : " + "}${Math.abs(w) === 1 ? "" : `${Math.abs(w)}×`}${ref(r)}`)
        .join("");
      return sp.divisor && sp.divisor !== 1 ? `(${t}) ÷ ${sp.divisor}` : t;
    },
  },
  neighbors: {
    title: "Neighbouring values",
    note: "For grids of measurements (teeth, sites): the order cells are visited in, and which neighbours predict each one.",
  },
  markov: {
    title: "Yes/no patterns",
    note: "Starting counts for yes/no fields, given the two values before. Keys that name a field the coder never sees have no effect.",
  },
  phrases: {
    title: "Expected phrases",
    note: "Text the text coder reads before the card's own text (section titles, profile URLs), so these cost little when they appear.",
  },
};
