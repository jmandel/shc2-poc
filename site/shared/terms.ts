/**
 * terms.ts — one name for each concept the pages show, and the names they no longer use.
 *
 * Labels on the pages take their names from here where practical (the header, the squeeze lab's
 * categories, the byte breakdown's categories, the home page's list of pages). RETIRED lists the
 * other names a concept has had; site/shared/scripts/review-site.ts checks that the built pages do
 * not show them. No DOM and no Node imports: browser code imports this too.
 */

/** Page names: the header, the page's h1 and the home page's links all use these. */
export const PAGE_NAMES = {
  home: "Home",
  viewer: "Viewer",
  import: "Import a calendar",
  lab: "Squeeze lab",
  explain: "How a card is packed",
  scan: "QR scan test",
  fit: "Fit a FHIR Bundle",
  developers: "For developers",
  reference: "Reference",
  profiles: "FHIR profiles",
} as const;

/** Names of the record's categories and of other recurring concepts. */
export const TERMS = {
  /** bleeding yes/no and the flow amount, as one category (the lab's switch, the byte breakdown) */
  bleeding: "Bleeding and flow",
  /** the daily yes/no fact on its own, and the amount */
  bleedingYesNo: "Bleeding (yes/no)",
  flow: "Flow amount",
  tests: "Ovulation, progesterone and pregnancy tests",
  ovulationTest: "Ovulation test",
  progesteroneTest: "Progesterone (PdG) test",
  pregnancyTest: "Pregnancy test",
  /** the model's intervals: contraception, pregnancy, breastfeeding */
  intervals: "Contraception, pregnancy and breastfeeding",
  procedures: "Procedures",
  /** intervals and procedures switched on or off together */
  context: "Contraception, pregnancy, breastfeeding and procedures",
  coverage: "Logging-completeness statements",
  source: "Source app",
  /** one of the generated example years */
  sample: "sample record",
  samples: "sample records",
  inputModel: "Input model",
  /** MODEL.md, rendered: the reasoning behind the model */
  modelDesign: "Model design",
} as const;

/** A QR size, written the same way everywhere: "Version 22" in prose, "Version 22-L" with its level. */
export const qrVersionText = (version: number, level?: "L" | "M" | "Q" | "H") => `Version ${version}${level ? `-${level}` : ""}`;

/** Names the pages no longer use, each with the name that replaces it. Matched against page text. */
export const RETIRED: { pattern: RegExp; use: string }[] = [
  { pattern: /Bleeding and cycles/, use: TERMS.bleeding },
  { pattern: /\bPdG tests?\b/, use: TERMS.progesteroneTest },
  { pattern: /\bProgesterone tests?\b/i, use: TERMS.progesteroneTest },
  { pattern: /Intervals and procedures/i, use: TERMS.context },
  { pattern: /\blactation\b/i, use: "breastfeeding" },
  { pattern: /Recorded context/i, use: TERMS.intervals },
  { pattern: /(?<!Logging-)\bCompleteness statements?\b/i, use: TERMS.coverage },
  { pattern: /Statements about the logging/i, use: TERMS.coverage },
  { pattern: /Logging, as stated/i, use: TERMS.coverage },
  { pattern: /Source application/i, use: TERMS.source },
  { pattern: /Exported from/i, use: TERMS.source },
  { pattern: /\bpersonas?\b/i, use: TERMS.sample },
  { pattern: /\bsynthetic records?\b/i, use: TERMS.samples },
  { pattern: /See where the bits go/i, use: PAGE_NAMES.explain },
  { pattern: /Squeeze a year/i, use: PAGE_NAMES.lab },
  { pattern: /Fit a Bundle\b/, use: PAGE_NAMES.fit },
  { pattern: /Fit a FHIR Bundle to a QR code/i, use: PAGE_NAMES.fit },
  { pattern: /Domain model/i, use: TERMS.modelDesign },
  { pattern: /Layer[- ]?0/i, use: "bleeding yes/no" },
  { pattern: /\bV(?:[1-9]|[1-3]\d|40)\b/, use: "Version N" },
  { pattern: /(?<!Version )\b(?:[1-9]|[1-3]\d|40)-[LMQH]\b/, use: "Version N-L" },
];

/** Every retired name in a text, with the name to use instead and a little context. */
export function retiredTerms(text: string): { found: string; use: string; context: string }[] {
  const out: { found: string; use: string; context: string }[] = [];
  for (const r of RETIRED) {
    const re = new RegExp(r.pattern.source, r.pattern.flags.includes("g") ? r.pattern.flags : r.pattern.flags + "g");
    for (const m of text.matchAll(re)) out.push({ found: m[0], use: r.use, context: text.slice(Math.max(0, m.index! - 40), m.index! + m[0].length + 40).replace(/\s+/g, " ") });
  }
  return out;
}

/**
 * A sample's title as the pages show it: without the "(d)" list letter of sample.ts, and with
 * "Layer-0-only" (the guide's term for bleeding yes/no with no flow amount) said in plain words, and
 * completeness statements called by their one name.
 */
export const sampleTitle = (title: string) =>
  title.replace(/^\(\w\)\s*/, "").replace(/\bminimal Layer-0-only tracker with gaps\b/, "minimal tracker with gaps: bleeding yes/no only, no flow amounts").replace(/Layer-0-only/g, "bleeding yes/no only")
    .replace(/(?<!logging-)\bcompleteness statements\b/g, "logging-completeness statements");
