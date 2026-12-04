/**
 * figo.ts — the bleeding pattern in the terms of FIGO's System 1, and the
 * irregular-cycle criteria of the international PCOS guideline, computed from the
 * periods and cycles the viewer found. Every threshold is in CRITERIA below, in one
 * place, because FIGO's ranges are under review.
 *
 * Each finding says how many cycles or periods it rests on. With fewer than
 * CRITERIA.minCycles it is "not assessed"; with fewer than minCyclesIrregular when
 * the cycles vary, it carries a caveat. Nothing here is a diagnosis; the page words the PCOS-guideline result as
 * "consistent with".
 */
import { median } from "./dates.ts";

/**
 * Sources, cited on the page. Checked 2026-12-03 against PubMed (E-utilities esummary and abstracts)
 * and, for the FIGO limits and the PCOS-guideline definition, against open-access full text in Europe
 * PMC: bibliographic details as PubMed gives them; numbers as the abstracts or full texts state them.
 *  - FIGO 2018 (PMID 30198563): System 1 limits (24–38 days; up to 8 days; shortest-to-longest variation
 *    ≤9 days at 18–25 and 42–45, ≤7 at 26–41; intermenstrual bleeding random, or early, mid or late
 *    cycle) confirmed in the FIGO committee's own 2023 summary, Jain, Munro, Critchley (PMID 37538019).
 *    It defines absent bleeding as amenorrhoea without a number of days; the 90 days below is this viewer's.
 *  - Teede 2023 (JCEM version, PMID 37580314, PMC10505534): irregular cycles, recommendation 1.1.1.
 *  - Rotterdam 2004 (PMID 14711538): bibliographic details only.
 *  - Fraser 1985 (PMID 3969232) abstract: blood was on average 36.1% (±3.6% SEM) of the menstrual
 *    discharge, ranging from 1.6% to 81.7% between women.
 *  - Fraser 2001 (PMID 11704173) abstract: blood was 48% of total flow for blood loss over 60 mL and 50%
 *    for over 100 mL.
 *  - The 80 mL blood-loss threshold: used to define heavy menstrual bleeding in trials measuring blood
 *    by alkaline hematin, e.g. Creinin 2023 (PMID 37023455). Hallberg 1966 (PMID 5922481) has no abstract
 *    in PubMed; it is cited as the population study of measured menstrual blood loss, not for the threshold.
 */
export const SOURCES = {
  figo: "Munro MG, Critchley HOD, Fraser IS; FIGO Menstrual Disorders Committee. The two FIGO systems for normal and abnormal uterine bleeding symptoms and classification of causes of abnormal uterine bleeding in the reproductive years: 2018 revisions. Int J Gynaecol Obstet. 2018;143(3):393–408. doi:10.1002/ijgo.12666",
  figo2023: "Jain V, Munro MG, Critchley HOD. Contemporary evaluation of women and girls with abnormal uterine bleeding: FIGO Systems 1 and 2. Int J Gynaecol Obstet. 2023;162 Suppl 2. doi:10.1002/ijgo.14946",
  pcos: "Teede HJ, Tay CT, Laven JJE, et al. Recommendations from the 2023 international evidence-based guideline for the assessment and management of polycystic ovary syndrome. J Clin Endocrinol Metab. 2023;108(10):2447–2469. doi:10.1210/clinem/dgad463",
  rotterdam: "Rotterdam ESHRE/ASRM-Sponsored PCOS Consensus Workshop Group. Revised 2003 consensus on diagnostic criteria and long-term health risks related to polycystic ovary syndrome. Fertil Steril. 2004;81(1):19–25. doi:10.1016/j.fertnstert.2003.10.004",
  creinin: "Creinin MD, Barnhart KT, Gawron LM, et al. Heavy menstrual bleeding treatment with a levonorgestrel 52-mg intrauterine device. Obstet Gynecol. 2023;141:971–978. doi:10.1097/AOG.0000000000005137",
  hallberg: "Hallberg L, Högdahl AM, Nilsson L, Rybo G. Menstrual blood loss: a population study. Variation at different ages and attempts to define normality. Acta Obstet Gynecol Scand. 1966;45(3):320–351. doi:10.3109/00016346609158455",
  fraser1985: "Fraser IS, McCarron G, Markham R, Resta T. Blood and total fluid content of menstrual discharge. Obstet Gynecol. 1985;65(2):194–198. PMID 3969232",
  fraser2001: "Fraser IS, Warner P, Marantos PA. Estimating menstrual blood loss in women with normal and excessive menstrual fluid volume. Obstet Gynecol. 2001;98(5 Pt 1):806–814. doi:10.1016/s0029-7844(01)01581-2",
} as const;

/** Every threshold the page applies. */
export const CRITERIA = {
  figo: {
    /** frequency, days between onsets: under 24 frequent, 24–38 normal, over 38 infrequent */
    frequencyLow: 24,
    frequencyHigh: 38,
    /** FIGO calls absent bleeding amenorrhoea and gives no number of days; this viewer reports it after 90 days without a period */
    absentDays: 90,
    /** duration: over 8 days prolonged */
    durationMax: 8,
    /** regularity, shortest-to-longest cycle variation: at most 7 days for ages 26–41, 9 for 18–25 and 42–45 */
    variationByAge: [{ from: 18, to: 25, max: 9 }, { from: 26, to: 41, max: 7 }, { from: 42, to: 45, max: 9 }],
    variationNoAge: { normal: 7, upTo: 9 },
  },
  pcosGuideline: {
    /** more than 3 years after menarche: under 21 or over 35 days, or fewer than 8 cycles a year */
    shortCycle: 21,
    longCycle: 35,
    cyclesPerYear: 8,
    /** more than 1 year after menarche: any one cycle over 90 days */
    veryLongCycle: 90,
  },
  /** findings resting on fewer cycles than this carry a caveat */
  minCycles: 3,
  /** ... and on fewer than this when the cycles are irregular */
  minCyclesIrregular: 6,
  /** blood loss per period above which trials define heavy menstrual bleeding, mL, measured as blood (e.g. Creinin 2023) */
  heavyBloodLossMl: 80,
  /** blood as a share of menstrual fluid: mean 36% (range 1.6–82%) in Fraser 1985; 48% above 60 mL and 50% above 100 mL of blood in Fraser 2001 */
  bloodShareOfFluid: { mean1985: 0.36, over100mlBlood2001: 0.5 },
} as const;

export interface Finding {
  /** FIGO's name for the parameter */
  parameter: string;
  /** the finding in FIGO's words, or "not assessed" */
  value: string;
  /** what it rests on */
  evidence: string;
  caveat?: string;
  /** a qualification that is not about the number of cycles (a reduced card) */
  note?: string;
}

export interface PatternInput {
  /** lengths of the cycles the viewer counts (complete, start known, not excluded) */
  cycleLengths: number[];
  /** durations of periods with both ends inside the window */
  periodLengths: number[];
  /** intermenstrual bleeding: each spotting episode's cycle and its position in it */
  spotting: { cycle: number; position: "early" | "mid" | "late" }[];
  cyclesWithSpotting: number;
  cyclesExamined: number;
  /** longest stretch without bleeding, days, and whether the record makes it trustworthy */
  longestNoBleed: number;
  /** age at the end of the record, when the birth date gives it */
  age: number | null;
  /** when the age is uncertain (a birth year, or a birthday in the record's last month): the two possible ages */
  ageRange?: [number, number] | null;
  /** periods counted and the number of days they were counted over */
  periods: number;
  windowDays: number;
}

/** The regularity limit for an age, or for an age known only to lie in a range (a birth year gives two possible ages). */
export function variationLimit(age: number | null, range: [number, number] | null = null): { max: number; text: string; known: boolean } {
  const bands = CRITERIA.figo.variationByAge;
  const bandOf = (a: number) => bands.find((b) => a >= b.from && a <= b.to);
  if (age != null) {
    const band = bandOf(age);
    if (band) return { max: band.max, text: `${band.max} days or less at age ${band.from}–${band.to}`, known: true };
  }
  if (age == null && range) {
    const lo = bandOf(range[0]), hi = bandOf(range[1]);
    if (lo && lo === hi) return { max: lo.max, text: `${lo.max} days or less at age ${lo.from}–${lo.to} (the birth year gives age ${range[0]} or ${range[1]})`, known: true };
  }
  const byMax = new Map<number, string[]>();
  for (const b of bands) byMax.set(b.max, [...(byMax.get(b.max) ?? []), `${b.from}–${b.to}`]);
  const spelled = [...byMax.entries()].sort((a, b) => a[0] - b[0]).map(([m, ages]) => `${m} days or less at age ${ages.join(" and ")}`).join(", ");
  return { max: CRITERIA.figo.variationNoAge.upTo, text: spelled, known: false };
}

export function figoPattern(x: PatternInput): { findings: Finding[]; irregular: boolean } {
  const f = CRITERIA.figo;
  const n = x.cycleLengths.length;
  const min = CRITERIA.minCycles;
  const varDays = n >= 2 ? Math.max(...x.cycleLengths) - Math.min(...x.cycleLengths) : null;
  const lim = variationLimit(x.age, x.ageRange ?? null);
  const irregular = n >= min && varDays != null && varDays > lim.max;
  const need = irregular ? CRITERIA.minCyclesIrregular : min;
  const few = (k: number, what: string) => (k < need ? `at least ${need} ${what}s are needed${irregular ? " when cycles vary this much" : ""} for a reliable pattern.` : undefined);
  const cyc = (k: number) => `${k} cycle${k === 1 ? "" : "s"}`;
  const per = (k: number) => `${k} period${k === 1 ? "" : "s"}`;
  /** Below the minimum nothing is assessed; the value says how much there is and how much is needed. */
  const notAssessed = (have: string) => `not assessed (${have}; ${min} needed)`;
  const out: Finding[] = [];

  // Frequency
  if (x.periods === 0 && x.longestNoBleed >= f.absentDays) out.push({ parameter: "Frequency", value: "absent (no bleeding)", evidence: `no period recorded in ${x.longestNoBleed} days` });
  else if (n >= min) {
    const m = median(x.cycleLengths)!;
    const v = m < f.frequencyLow ? "frequent" : m > f.frequencyHigh ? "infrequent" : "normal";
    out.push({ parameter: "Frequency", value: `${v} (median ${m} days; normal ${f.frequencyLow}–${f.frequencyHigh})`, evidence: cyc(n), caveat: few(n, "cycle") });
  } else out.push({ parameter: "Frequency", value: n ? notAssessed(cyc(n)) : "not assessed", evidence: n ? cyc(n) : "no complete cycle that can be counted" });

  // Duration
  const p = x.periodLengths;
  if (p.length >= min) {
    const m = median(p)!;
    out.push({ parameter: "Duration", value: `${m > f.durationMax ? "prolonged" : "normal"} (median ${m} days; normal ${f.durationMax} or fewer)`, evidence: per(p.length), caveat: few(p.length, "period") });
  } else out.push({ parameter: "Duration", value: p.length ? notAssessed(per(p.length)) : "not assessed", evidence: p.length ? per(p.length) : "no period with both ends inside the window" });

  // Regularity
  const byAge = !lim.known && varDays != null && varDays > CRITERIA.figo.variationNoAge.normal && varDays <= CRITERIA.figo.variationNoAge.upTo;
  if (n < min) out.push({ parameter: "Regularity", value: n ? notAssessed(cyc(n)) : "not assessed", evidence: n ? cyc(n) : "no complete cycle that can be counted" });
  else if (byAge) out.push({ parameter: "Regularity", value: `regular at ages 18–25 and 42–45, irregular at 26–41 (shortest to longest ${varDays} days; the record does not give the age)`, evidence: cyc(n), caveat: few(n, "cycle") });
  else out.push({ parameter: "Regularity", value: `${irregular ? "irregular" : "regular"} (shortest to longest ${varDays} day${varDays === 1 ? "" : "s"}; regular is ${lim.text})`, evidence: cyc(n), caveat: few(n, "cycle") });

  // Intermenstrual bleeding
  if (x.cyclesExamined && x.cyclesExamined < min) out.push({ parameter: "Intermenstrual bleeding", value: notAssessed(`${cyc(x.cyclesExamined)} examined`), evidence: `${cyc(x.cyclesExamined)} examined${x.spotting.length ? `, with ${x.spotting.length} spotting episode${x.spotting.length === 1 ? "" : "s"}` : ""}` });
  else if (x.cyclesExamined) {
    if (!x.spotting.length) out.push({ parameter: "Intermenstrual bleeding", value: "none recorded", evidence: `${cyc(x.cyclesExamined)} examined` });
    else {
      const byPos = new Map<string, number>();
      for (const s of x.spotting) byPos.set(s.position, (byPos.get(s.position) ?? 0) + 1);
      const [pos, k] = [...byPos.entries()].sort((a, b) => b[1] - a[1])[0]!;
      const cyclic = x.spotting.length >= 3 && x.cyclesWithSpotting >= 2 && k >= Math.ceil((2 * x.spotting.length) / 3);
      out.push({ parameter: "Intermenstrual bleeding", value: cyclic ? `cyclic (${pos} in the cycle)` : "random", evidence: `${x.spotting.length} spotting episode${x.spotting.length === 1 ? "" : "s"} in ${cyc(x.cyclesWithSpotting)} of ${x.cyclesExamined}`, caveat: few(x.cyclesExamined, "cycle") });
    }
  }
  return { findings: out, irregular };
}

/** The 2023 PCOS guideline's definition of irregular cycles (recommendation 1.1.1), as far as the log shows it. */
export function pcosIrregular(x: { cycleLengths: number[]; periods: number; windowDays: number; periodsComplete: boolean }): { met: string[]; evidence: string } | null {
  const c = CRITERIA.pcosGuideline;
  const met: string[] = [];
  const short = x.cycleLengths.filter((l) => l < c.shortCycle), long = x.cycleLengths.filter((l) => l > c.longCycle), veryLong = x.cycleLengths.filter((l) => l > c.veryLongCycle);
  // the cycle-length criteria need the same minimum of counted cycles as the FIGO findings; a cycle over 90 days is a one-cycle criterion
  const enough = x.cycleLengths.length >= CRITERIA.minCycles;
  if (short.length && enough) met.push(`${short.length} cycle${short.length > 1 ? "s" : ""} under ${c.shortCycle} days`);
  if (long.length && enough) met.push(`${long.length} cycle${long.length > 1 ? "s" : ""} over ${c.longCycle} days`);
  if (veryLong.length) met.push(`a cycle over ${c.veryLongCycle} days`);
  // Periods a year: only from a window of about a year whose bleeding log the person states is complete, or that has enough cycles to count.
  if (x.windowDays >= 330 && x.periodsComplete) {
    const perYear = Math.round((x.periods * 365) / x.windowDays);
    if (perYear < c.cyclesPerYear) met.push(`about ${perYear} periods a year (fewer than ${c.cyclesPerYear})`);
  }
  if (!met.length) return null;
  return { met, evidence: `${x.cycleLengths.length} counted cycle${x.cycleLengths.length === 1 ? "" : "s"}` };
}
