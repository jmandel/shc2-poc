/**
 * terms.ts — one name for each concept the pages show, and the names they no longer use.
 *
 * Labels on the pages take their names from here where practical (the header, the cycle-log record's
 * categories, the byte breakdown's categories, the home page's list of pages). RETIRED lists the
 * other names a concept has had; tools/site-qa/review-site.ts checks that the built pages do
 * not show them. No DOM and no Node imports: browser code imports this too.
 */

/** Page names: the header, the page's h1 and the home page's links all use these. */
export const PAGE_NAMES = {
  home: "Home",
  viewer: "Viewer",
  codecs: "Packs",
  packs: "Packs",
  inspector: "Pack inspector",
  import: "Import a calendar",
  scan: "Scan test",
  developers: "Developers",
  reference: "Reference",
  profiles: "FHIR profiles",
} as const;

/** Names of the record's categories and of other recurring concepts. */
export const TERMS = {
  /** bleeding yes/no and the flow amount, as one category */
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
  source: "Source app",
  /** one of the generated example records */
  sample: "sample record",
  samples: "sample records",
  inputModel: "Input model",
  /** MODEL.md, rendered: the reasoning behind the model */
  modelDesign: "Model design",
  /** unified string pool section */
  stringPool: "String pool",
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
  { pattern: /Source application/i, use: TERMS.source },
  { pattern: /Exported from/i, use: TERMS.source },
  { pattern: /\bpersonas?\b/i, use: TERMS.sample },
  { pattern: /\bsynthetic records?\b/i, use: TERMS.samples },
  // The cycle-log-only "Squeeze lab" and "How a card is packed" pages went with the codec they traced.
  { pattern: /See where the bits go|How a card is packed/i, use: "(removed)" },
  { pattern: /Squeeze a year|Squeeze lab/i, use: "(removed)" },
  { pattern: /\bcycle-year\b|\bCycleYear\b/i, use: "cycle-log / CycleLog" },
  { pattern: /Fit a Bundle\b/, use: "(removed)" },
  { pattern: /Fit a FHIR Bundle to a QR code/i, use: "(removed)" },
  { pattern: /Domain model/i, use: TERMS.modelDesign },
  { pattern: /Layer[- ]?0/i, use: "bleeding yes/no" },
  { pattern: /Pack Explorer|Artifact Inspector/i, use: PAGE_NAMES.inspector },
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
 * Protocol & spec retired terms (D6 descriptive naming + removed model/registry wording).
 * Enforced across code and normative docs by `tools/docs-check.ts` via `checkSpecRetiredTerms()`.
 */
export const SPEC_RETIRED_TERMS: { pattern: RegExp; use: string }[] = [
  { pattern: /\bMode\s+[A-F](?:\+[A-F])?\b/g, use: "unsigned card / hash-listed card / signed card / linked record" },
  { pattern: /\b1A\b/g, use: "card contents / embedded link" },
  { pattern: /\bLayer\s+[1-3]\b/g, use: "QR text / card / authentication wrapper / codec" },
  { pattern: /\bCodec\s+#\d+\b/g, use: "codec name (fhir-generic, cycle-log)" },
  { pattern: /\btracking window\b/gi, use: "recorded span / date span" },
  { pattern: /\bper-day array\b/gi, use: "entry array" },
  { pattern: /\bcycle-year\b/gi, use: "cycle-log" },
  { pattern: /registry id 1\b.*cycle-log|cycle-log.*registry id 1\b/gi, use: "hash-addressed cycle-log" },
];

export interface SpecRetiredTermHit {
  match: string;
  use: string;
  line: number;
  context: string;
}

/** Checks text against `SPEC_RETIRED_TERMS` and returns every match with its replacement and line number. */
export function checkSpecRetiredTerms(text: string): SpecRetiredTermHit[] {
  const out: SpecRetiredTermHit[] = [];
  for (const r of SPEC_RETIRED_TERMS) {
    const re = new RegExp(r.pattern.source, r.pattern.flags.includes("g") ? r.pattern.flags : r.pattern.flags + "g");
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      let line = 1;
      for (let i = 0; i < idx; i++) {
        if (text.charCodeAt(i) === 10) line++;
      }
      out.push({
        match: m[0],
        use: r.use,
        line,
        context: text.slice(Math.max(0, idx - 40), idx + m[0].length + 40).replace(/\s+/g, " "),
      });
    }
  }
  return out;
}

/**
 * A sample's title as the pages show it: without the "(d)" list letter of sample.ts, and with
 * "Layer-0-only" (the guide's term for bleeding yes/no with no flow amount) said in plain words.
 */
export const sampleTitle = (title: string) =>
  title.replace(/^\(\w\)\s*/, "").replace(/\bminimal Layer-0-only tracker with gaps\b/, "minimal tracker with gaps: bleeding yes/no only, no flow amounts").replace(/Layer-0-only/g, "bleeding yes/no only");
