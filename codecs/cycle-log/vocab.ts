/**
 * vocab.ts — code systems, FHIR CodeableConcept/Coding helpers, and every built-in table.
 *
 * Concepts in the model are either readable built-in keywords (for built-in slots) or
 * standard FHIR R4 `CodeableConcept` objects (`{ coding: [Coding]; text?: string } | { text: string }`).
 * Internally, `ccToKey` / `keyToCC` and `codingToKey` / `keyToCoding` convert between
 * model concepts and a compact string key (`ConceptKey`: bare SNOMED CT id,
 * `"<system>|<code>"`, or `"\0text:<text>"` for text-only concepts) for maps, sets,
 * sorting, and FHIR profile generation.
 *
 * Built-in tables and enumerations are shortcuts that make expected content
 * cheap. Every built-in coded series also accepts any `CodeableConcept` as an escape
 * value, and anything without a built-in slot goes into a custom series.
 * Each table's order is its canonical order and, for a codec, its index space.
 */

/** URL of the CodeSystem holding this codec's proposed concepts (CodeSystem-cycle-log.json). The only place it is spelled out. */
export const CYCLE_LOG_CS = "https://lab.smarthealth.cards/CodeSystem/cycle-log";

export const SYS = {
  sct: "http://snomed.info/sct",
  loinc: "http://loinc.org",
  rxnorm: "http://www.nlm.nih.gov/research/umls/rxnorm",
  ucum: "http://unitsofmeasure.org",
  proposed: CYCLE_LOG_CS,
  atc: "http://www.whocc.no/atc",
  icd10cm: "http://hl7.org/fhir/sid/icd-10-cm",
  ndc: "http://hl7.org/fhir/sid/ndc",
  obsCat: "http://terminology.hl7.org/CodeSystem/observation-category",
  conditionClinical: "http://terminology.hl7.org/CodeSystem/condition-clinical",
} as const;

/** Systems a codec should be able to name in a few bits; any other absolute URI is spelled out. */
export const WELL_KNOWN_SYSTEMS: readonly string[] = [SYS.sct, SYS.loinc, SYS.rxnorm, SYS.ucum, SYS.proposed, SYS.atc, SYS.icd10cm, SYS.ndc];

export type ConceptKey = string;
export interface Coding { system: string; code: string; display?: string }
export type Code = Coding;
export type CodeableConcept =
  | { coding: [Coding]; text?: string }
  | { text: string };

export const isWellKnownSystem = (system: string): boolean => WELL_KNOWN_SYSTEMS.includes(system);

/** Internal key prefix for text-only CodeableConcepts (`{ text }`), collision-proof against all URIs and SNOMED CT ids. */
export const TEXT_KEY_PREFIX = "\0text:";
export const isTextOnlyKey = (key: ConceptKey): boolean => key.startsWith(TEXT_KEY_PREFIX);
export const textOnlyKey = (text: string): ConceptKey => `${TEXT_KEY_PREFIX}${text}`;
export const textFromKey = (key: ConceptKey): string | null => (isTextOnlyKey(key) ? key.slice(TEXT_KEY_PREFIX.length) : null);

/** Structural check for a FHIR R4 CodeableConcept (`{ coding: [Coding]; text?: string } | { text: string }`). */
export function isCodeableConcept(v: unknown): v is CodeableConcept {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const hasCoding = Array.isArray(o.coding) && o.coding.length === 1
    && o.coding[0] !== null && typeof o.coding[0] === "object" && !Array.isArray(o.coding[0])
    && typeof (o.coding[0] as any).system === "string" && typeof (o.coding[0] as any).code === "string";
  const hasText = typeof o.text === "string";
  if (!hasCoding && !hasText) return false;
  if (o.coding !== undefined && !hasCoding) return false;
  if (o.text !== undefined && !hasText) return false;
  return true;
}

/* ---- concept keys & Coding helpers ------------------------------------- */

export const SHL_LIMITS = {
  urlMaxBytes: 512,
  flagMaxBytes: 16,
  labelMaxBytes: 128,
} as const;

export const LIMITS = {
  maxDays: 10000,
  systemMaxChars: 255,
  codeMaxChars: 128,
  labelMaxChars: 128,
  maxLabels: 512,
  maxCustomSeries: 32,
  maxComponents: 16,
  maxIntervals: 256,
  maxProcedures: 512,
  /** A custom quantity's magnitude as a decimal is below this (with at most 6 decimals: 15 significant digits, exact in a double). */
  quantityLimit: 1_000_000_000,
  /** So the integer v at its scale is at most this. */
  quantityMaxAbs: 999_999_999_999_999,
  quantityMaxScale: 6,
  unitMaxChars: 64,
  patientNameMaxChars: 64,
  patientGivenMax: 3,
} as const;

// Verhoeff tables (SNOMED CT check digit).
const VD = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const VP = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];

/** Why a string is not a valid SNOMED CT concept id, or null if it is. */
export function sctidProblem(s: string): string | null {
  if (!/^\d+$/.test(s)) return "is not all digits";
  if (s.length < 6 || s.length > 18) return `has ${s.length} digits (SNOMED CT ids have 6–18)`;
  if (s[0] === "0") return "has a leading zero";
  let c = 0;
  const d = s.split("").reverse().map(Number);
  for (let i = 0; i < d.length; i++) c = VD[c][VP[i % 8][d[i]]];
  if (c !== 0) return "fails the Verhoeff check digit";
  const partition = s.slice(-3, -1);
  if (partition !== "00" && partition !== "10") return `has partition ${partition}, so it is a description or relationship id, not a concept id`;
  return null;
}
export const isConceptId = (s: string) => sctidProblem(s) === null;

// Control characters and lone surrogates are never allowed in codes or displays.
const BAD_CHARS = /[\u0000-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const SYSTEM_RE = /^[A-Za-z][A-Za-z0-9+.-]*:[\x21-\x7b\x7d\x7e]+$/;

export function parseConcept(key: ConceptKey): Code {
  if (/^\d+$/.test(key)) return { system: SYS.sct, code: key };
  const i = key.indexOf("|");
  return i < 0 ? { system: "", code: key } : { system: key.slice(0, i), code: key.slice(i + 1) };
}

/** Canonical internal key for a coding (SNOMED CT ids become bare). */
export function conceptKey(system: string, code: string): ConceptKey {
  return system === SYS.sct && isConceptId(code) ? code : `${system}|${code}`;
}

/** Convert a FHIR Coding to its canonical internal key. */
export function codingToKey(c: { system: string; code: string }): ConceptKey {
  return conceptKey(c.system, c.code);
}

/** Convert an internal key (and optional display) to a FHIR Coding. */
export function keyToCoding(key: ConceptKey, display?: string): Coding {
  const { system, code } = parseConcept(key);
  return display != null ? { system, code, display } : { system, code };
}

/** Convert a FHIR CodeableConcept to its canonical internal key. */
export function ccToKey(cc: CodeableConcept): ConceptKey {
  if ("coding" in cc && Array.isArray(cc.coding) && cc.coding.length === 1) return codingToKey(cc.coding[0]);
  return textOnlyKey((cc as { text: string }).text);
}

/** Convert an internal key (and optional display / text) to a FHIR CodeableConcept. */
export function keyToCC(key: ConceptKey, display?: string, text?: string): CodeableConcept {
  if (isTextOnlyKey(key)) return { text: key.slice(TEXT_KEY_PREFIX.length) };
  const coding = keyToCoding(key, display);
  return text != null ? { coding: [coding], text } : { coding: [coding] };
}

/** Why `system` is not a valid Coding.system URI, or null. */
export function systemProblem(system: unknown): string | null {
  if (typeof system !== "string" || !system) return "must be a non-empty string";
  if (system.length > LIMITS.systemMaxChars) return `system URI has ${system.length} characters (limit ${LIMITS.systemMaxChars})`;
  if (!SYSTEM_RE.test(system)) return `system "${system}" is not an absolute URI of printable ASCII without spaces or "|"`;
  return null;
}

/** Why `code` is not a valid Coding.code for `system`, or null. */
export function codeProblem(system: string, code: unknown): string | null {
  if (typeof code !== "string" || !code) return "code must be a non-empty string";
  if (system === SYS.sct) {
    const p = sctidProblem(code);
    return p ? `SNOMED CT code "${code}" ${p}` : null;
  }
  if ([...code].length > LIMITS.codeMaxChars) return `code has ${[...code].length} characters (limit ${LIMITS.codeMaxChars})`;
  if (BAD_CHARS.test(code)) return "code contains a control character or an unpaired surrogate";
  if (!/^\S+( \S+)*$/u.test(code) || /[^\S ]/u.test(code)) return "code must have no leading, trailing, repeated or non-space whitespace (FHIR code syntax)";
  return null;
}

/** Why `key` is not a valid canonical concept key, or null. */
export function conceptProblem(key: unknown): string | null {
  if (typeof key !== "string" || !key) return "must be a non-empty string";
  if (/^\d+$/.test(key)) { const p = sctidProblem(key); return p ? `SNOMED CT id ${key} ${p}` : null; }
  const { system, code } = parseConcept(key);
  if (!system) return `"${key}" is neither a SNOMED CT id nor "<system>|<code>"`;
  const sp = systemProblem(system);
  if (sp) return sp;
  if (system === SYS.sct) return isConceptId(code) ? `SNOMED CT codes are written bare: use "${code}"` : `SNOMED CT code "${code}" ${sctidProblem(code)}`;
  return codeProblem(system, code);
}

export function labelProblem(label: unknown): string | null {
  if (typeof label !== "string" || !label) return "must be a non-empty string";
  if ([...label].length > LIMITS.labelMaxChars) return `has ${[...label].length} characters (limit ${LIMITS.labelMaxChars})`;
  if (BAD_CHARS.test(label)) return "contains a control character or an unpaired surrogate";
  if (label.trim() !== label) return "has leading or trailing whitespace";
  return null;
}
export const displayProblem = labelProblem;

/** Code-point order (equals UTF-8 byte order). */
export function codePointCompare(a: string, b: string): number {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}

/**
 * Canonical concept order relative to a built-in table: table order first, then
 * SNOMED CT ids ascending numerically, then other coded keys in code-point order,
 * then text-only keys in code-point order of their text.
 */
export function compareConcepts(index: Map<string, number> = new Map()) {
  return (a: ConceptKey, b: ConceptKey): number => {
    const ia = index.get(a), ib = index.get(b);
    if (ia != null || ib != null) return ia == null ? 1 : ib == null ? -1 : ia - ib;
    const ta = isTextOnlyKey(a), tb = isTextOnlyKey(b);
    if (ta !== tb) return ta ? 1 : -1;
    if (ta && tb) return codePointCompare(a.slice(TEXT_KEY_PREFIX.length), b.slice(TEXT_KEY_PREFIX.length));
    const sa = /^\d+$/.test(a), sb = /^\d+$/.test(b);
    if (sa && sb) { const x = BigInt(a), y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; }
    if (sa !== sb) return sa ? -1 : 1;
    return codePointCompare(a, b);
  };
}
export const compareAnyConcept = compareConcepts();

/* ---- enumerations ------------------------------------------------------ */

export const BLEEDING = ["no-bleeding", "flow-none", "bleeding", "spotting", "light", "moderate", "heavy"] as const;
export const MUCUS = ["dry", "sticky", "creamy", "watery", "egg-white"] as const;
export const OVULATION_TEST = ["negative", "lh-surge", "estrogen-surge", "indeterminate"] as const;
export const TEST_RESULT = ["negative", "positive", "indeterminate"] as const;
export const SEX = ["none", "protected", "unprotected", "unspecified"] as const;
export const MOOD = ["very-unpleasant", "unpleasant", "slightly-unpleasant", "neutral", "slightly-pleasant", "pleasant", "very-pleasant"] as const;
export const ENERGY = ["exhausted", "low", "high", "energized"] as const;
export const PILL_LOG = ["taken", "missed"] as const;
export const MED_STATUS = ["taken", "not-taken"] as const;
export const INTERVAL_KIND = [
  "none", "combined-pill", "progestin-pill", "patch", "ring", "injection", "implant",
  "hormonal-iud", "copper-iud", "iud-unspecified", "condom", "fertility-awareness", "lactational-amenorrhea",
  "pregnant", "breastfeeding",
] as const;
export const PROCEDURE = [
  "iud-insertion", "iud-removal", "implant-insertion", "implant-removal", "emergency-contraception",
  "hysterectomy", "endometrial-ablation", "oophorectomy", "bilateral-oophorectomy", "myomectomy", "d-and-c", "polypectomy", "uterine-artery-embolization",
] as const;
/** Condition clinical status (`Condition.clinicalStatus`, all 6 FHIR R4 `condition-clinical` codes; absent = not stated). */
export const CONDITION_STATUS = ["active", "recurrence", "relapse", "inactive", "remission", "resolved"] as const;
/** Official HL7 FHIR R4 `condition-clinical` display strings for `Condition.clinicalStatus`. */
export const CONDITION_STATUS_DISPLAY: Record<(typeof CONDITION_STATUS)[number], string> = {
  active: "Active",
  recurrence: "Recurrence",
  relapse: "Relapse",
  inactive: "Inactive",
  remission: "Remission",
  resolved: "Resolved",
};
/** Wearable nightly temperature: deviation from the device's personal baseline, or absolute skin/wrist temperature. */
export const SKIN_TEMP_KIND = ["deviation", "absolute"] as const;
/** Built-in reasons a BBT or skin temperature reading was marked excluded / disturbed. */
export const EXCLUDE_REASON = ["fever", "alcohol", "poor-sleep", "late-wake", "travel", "stress", "medication", "other"] as const;

/* ---- built-in series codes (Observation.code) -------------------------- */

const k = (system: string, code: string): ConceptKey => conceptKey(system, code);
/** Observation.code of every built-in, with its official verified display string (<= 128 chars). */
export const OBS = {
  bleeding: { system: SYS.proposed, code: "menstrual-bleeding", display: "Menstrual bleeding" },
  flow: { system: SYS.proposed, code: "menstrual-flow", display: "Patient-reported menstrual flow category" },
  pain: { system: SYS.loinc, code: "72514-3", display: "Pain severity - 0-10 verbal numeric rating [Score] - Reported" },
  symptom: { system: SYS.proposed, code: "symptom", display: "Symptom" },
  bbt: { system: SYS.proposed, code: "basal-body-temperature", display: "Basal body temperature" },
  mucus: { system: SYS.proposed, code: "cervical-mucus", display: "Cervical mucus quality (self-observed)" },
  ovulationTest: { system: SYS.proposed, code: "ovulation-test", display: "Home urine ovulation test result" },
  progesteroneTest: { system: SYS.proposed, code: "pdg-test", display: "Home urine progesterone metabolite (PdG) test result" },
  pregnancyTest: { system: SYS.loinc, code: "2106-3", display: "Choriogonadotropin [Presence] in Urine" },
  sex: { system: SYS.sct, code: "364316005", display: "Sexual intercourse observable" },
  mood: { system: SYS.proposed, code: "mood-valence", display: "Self-rated mood valence (7-point)" },
  energy: { system: SYS.proposed, code: "energy-level", display: "Self-rated energy level (4-point)" },
  sleep: { system: SYS.loinc, code: "93832-4", display: "Sleep duration" },
  pill: { system: SYS.proposed, code: "contraceptive-pill-taken", display: "Contraceptive pill taken (self-reported)" },
  volume: { system: SYS.proposed, code: "menstrual-fluid-volume", display: "Menstrual fluid volume collected (measured)" },
  skinTempDeviation: { system: SYS.proposed, code: "skin-temperature-deviation", display: "Nightly skin temperature deviation from personal baseline (wearable)" },
  skinTempAbsolute: { system: SYS.proposed, code: "nightly-skin-temperature", display: "Nightly skin temperature (wearable, absolute)" },
  contraception: { system: SYS.loinc, code: "8659-5", display: "Birth control method - Reported" },
  pregnancy: { system: SYS.loinc, code: "82810-3", display: "Pregnancy status" },
  lactation: { system: SYS.loinc, code: "63895-7", display: "Breastfeeding status" },
} satisfies Record<string, Code>;
export const VITAL_SIGNS: Code = { system: SYS.obsCat, code: "vital-signs", display: "Vital Signs" };

/** Per-reading temperature exclusion components (used on BBT and skinTemp Observations). */
export const EXCLUDED_COMP: Code = { system: SYS.proposed, code: "reading-excluded", display: "Reading excluded from baseline/shift" };
export const EXCLUDE_REASON_COMP: Code = { system: SYS.proposed, code: "reading-exclusion-reason", display: "Reason reading was excluded" };
export const EXCLUDE_REASON_KEY: Record<(typeof EXCLUDE_REASON)[number], ConceptKey> = {
  fever: k(SYS.proposed, "exclude-fever"),
  alcohol: k(SYS.proposed, "exclude-alcohol"),
  "poor-sleep": k(SYS.proposed, "exclude-poor-sleep"),
  "late-wake": k(SYS.proposed, "exclude-late-wake"),
  travel: k(SYS.proposed, "exclude-travel"),
  stress: k(SYS.proposed, "exclude-stress"),
  medication: k(SYS.proposed, "exclude-medication"),
  other: k(SYS.proposed, "exclude-other"),
};
export const EXCLUDE_REASON_BY_KEY = new Map<ConceptKey, (typeof EXCLUDE_REASON)[number]>(
  EXCLUDE_REASON.map((r) => [EXCLUDE_REASON_KEY[r], r]),
);

/**
 * Screening questions the person answers (LOINC). Coded questions take a built-in
 * answer name (or any concept); quantity questions take an integer in `range`.
 */
export const QUESTIONS = {
  "usual-cycle-length": { code: k(SYS.loinc, "64700-8"), answers: { "<21": "LA14649-0", "21-25": "LA14650-8", "26-32": "LA14651-6", "33-35": "LA14652-4", "36-90": "LA14653-2", ">90": "LA14654-0", "too-variable": "LA14655-7", "dont-know": "LA12688-0" } },
  "periods-per-year": { code: k(SYS.loinc, "92656-8"), unit: "/a", range: [0, 100] },
  "missed-periods-3-months": { code: k(SYS.loinc, "65930-0"), unit: "{#}/(3.mo)", range: [0, 3] },
  "period-in-last-year": { code: k(SYS.loinc, "63889-0"), answers: { yes: "LA33-6", no: "LA32-8" } },
  "periods-stopped": { code: k(SYS.loinc, "64701-6"), answers: { "yes-no-periods": "LA14656-5", "yes-hormones": "LA14657-3", no: "LA32-8", "not-sure": "LA12693-0" } },
  "age-periods-stopped": { code: k(SYS.loinc, "64702-4"), unit: "a", range: [0, 100] },
  "age-at-menarche": { code: k(SYS.loinc, "63888-2"), unit: "a", range: [0, 100] },
} as const;
export type Question = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as Question[];
export const isCodedQuestion = (q: Question) => "answers" in QUESTIONS[q];
/** Answer names of a coded question, in table order. */
export const answerNames = (q: Question): string[] => Object.keys((QUESTIONS[q] as any).answers ?? {});
/** Answer concept key for a coded question's answer name. */
export const answerKey = (q: Question, name: string): ConceptKey | undefined => {
  const a = (QUESTIONS[q] as any).answers?.[name];
  return a ? k(SYS.loinc, a) : undefined;
};

/** Observation.code values a custom series may not use: every built-in code. */
export const RESERVED_SERIES_CODES = new Set([...Object.values(OBS).map((c) => k(c.system, c.code)), ...QUESTION_NAMES.map((q) => QUESTIONS[q].code)]);
/**
 * LOINC codes for which the HL7 validator applies an R4 vital-signs profile
 * (which then requires category vital-signs, a subject, and the profile's
 * "magic" code). This is the R4 ValueSet observation-vitalsignresult plus the
 * related codes the validator maps to each profile, taken from the IG
 * Publisher 3.0.9 jar (org/hl7/fhir/validation/instance/advisor/
 * BasePolicyAdvisorForFullValidation). Intervals may not use them; a custom
 * series with one of them is a vital sign and is written with category
 * vital-signs (README.md, FHIR mapping).
 */
export const R4_VITAL_SIGN_CODES = new Set([
  // vitalspanel, resprate
  "85353-1", "9279-1", "76170-0", "76172-6", "76171-8", "19840-8", "33438-3", "76270-8", "11291-2",
  // heartrate
  "60978-4", "73795-7", "73799-9", "76476-1", "76477-9", "8867-4", "8889-8", "8890-6", "8891-4", "8892-2", "8893-0", "40443-4", "55425-3", "68999-2", "11328-2", "69000-8", "8886-4",
  // oxygensat
  "2708-6", "19224-5", "20564-1", "2709-4", "2710-2", "2713-6", "51733-4", "59408-5", "59417-6", "89276-0", "97549-0",
  // bodytemp
  "8310-5", "60834-9", "60835-6", "60836-4", "60838-0", "60955-2", "61009-7", "75539-7", "75987-8", "76010-8", "76011-6", "76278-1", "8309-7", "8328-7", "8329-5", "8330-3", "8331-1", "8332-9", "8333-7", "8334-5", "91371-5", "98657-0", "98663-8",
  // bodyheight, headcircum, bodyweight, bmi, bp
  "8302-2", "3137-7", "3138-5", "8306-3", "8308-9", "9843-4", "8287-5", "29463-7", "3141-9", "3142-7", "75292-3", "79348-9", "8350-1", "8351-9",
  "39156-5", "89270-3", "85354-9", "35094-2", "8459-0", "76534-7", "55284-4", "8480-6", "8462-4", "8478-0",
].map((c) => k(SYS.loinc, c)));

/**
 * What the R4 vital-signs profiles (hl7.fhir.r4.core 4.0.1: heartrate, resprate,
 * oxygensat, bodyheight, headcircum, bodyweight, bmi, bp) fix for their own code:
 * the value is a Quantity whose UCUM code is one of `units`, or (bp) the reading
 * has components, and those with these codes are Quantities in one of their
 * units. A custom series with the code must have that shape. Codes absent here (the
 * validator's related codes, the panel 85353-1) get the category only. The
 * bp profile also needs both components in every reading; a reading without
 * one is carried but does not conform (README.md, FHIR mapping).
 */
export const VITAL_SIGN_PROFILES: Record<ConceptKey, { profile: string; units?: readonly string[]; components?: Record<ConceptKey, readonly string[]> }> = {
  [k(SYS.loinc, "8310-5")]: { profile: "bodytemp", units: ["Cel", "[degF]"] },
  [k(SYS.loinc, "8867-4")]: { profile: "heartrate", units: ["/min"] },
  [k(SYS.loinc, "9279-1")]: { profile: "resprate", units: ["/min"] },
  [k(SYS.loinc, "2708-6")]: { profile: "oxygensat", units: ["%"] },
  [k(SYS.loinc, "8302-2")]: { profile: "bodyheight", units: ["cm", "[in_i]"] },
  [k(SYS.loinc, "9843-4")]: { profile: "headcircum", units: ["cm", "[in_i]"] },
  [k(SYS.loinc, "29463-7")]: { profile: "bodyweight", units: ["kg", "g", "[lb_av]"] },
  [k(SYS.loinc, "39156-5")]: { profile: "bmi", units: ["kg/m2"] },
  [k(SYS.loinc, "85354-9")]: { profile: "bp", components: { [k(SYS.loinc, "8480-6")]: ["mm[Hg]"], [k(SYS.loinc, "8462-4")]: ["mm[Hg]"] } },
};
/** The R4 vitalsigns profile binds a Quantity component's unit to ucum-vitals-common (required). */
export const UCUM_VITALS_COMMON: readonly string[] = ["%", "cm", "[in_i]", "kg", "g", "[lb_av]", "Cel", "[degF]", "mm[Hg]", "/min", "kg/m2", "m2"];

/* ---- built-in value vocabularies (index-aligned with the enumerations) -- */

const SCT_NEG = k(SYS.sct, "260385009"), SCT_POS = k(SYS.sct, "10828004"), SCT_IND = k(SYS.sct, "82334004");
export const FLOW_VALUE: Record<string, ConceptKey> = {
  "flow-none": k(SYS.proposed, "flow-none"), spotting: k(SYS.proposed, "flow-spotting"), light: k(SYS.proposed, "flow-light"),
  moderate: k(SYS.proposed, "flow-moderate"), heavy: k(SYS.proposed, "flow-heavy"),
};
export const FLOW_BY_KEY = new Map<ConceptKey, (typeof BLEEDING)[number]>(
  Object.entries(FLOW_VALUE).map(([name, key]) => [key, name as (typeof BLEEDING)[number]]),
);
export const LEVELS = {
  mucus: MUCUS.map((m) => k(SYS.proposed, `mucus-${m}`)),
  ovulationTest: OVULATION_TEST.map((v) => (v === "negative" ? SCT_NEG : v === "lh-surge" ? SCT_POS : v === "indeterminate" ? SCT_IND : k(SYS.proposed, "estrogen-surge"))),
  progesteroneTest: TEST_RESULT.map((v) => (v === "negative" ? SCT_NEG : v === "positive" ? SCT_POS : SCT_IND)),
  pregnancyTest: TEST_RESULT.map((v) => (v === "negative" ? SCT_NEG : v === "positive" ? SCT_POS : SCT_IND)),
  sex: SEX.map((v) => v === "none" ? k(SYS.proposed, "no-sexual-intercourse") : v === "protected" ? k(SYS.sct, "63537005") : v === "unprotected" ? k(SYS.sct, "2314005") : k(SYS.sct, "70256003")),
  mood: MOOD.map((v) => k(SYS.proposed, `valence-${v}`)),
  energy: ENERGY.map((v) => k(SYS.proposed, `energy-${v}`)),
} as const;
export const LEVEL_NAMES = { mucus: MUCUS, ovulationTest: OVULATION_TEST, progesteroneTest: TEST_RESULT, pregnancyTest: TEST_RESULT, sex: SEX, mood: MOOD, energy: ENERGY } as const;
export type CodedSeries = keyof typeof LEVELS;
export const CODED_SERIES = Object.keys(LEVELS) as CodedSeries[];

export interface VocabEntry { id: ConceptKey; label: string; source: string }
/** Built-in symptoms: 0–13 the starter set of the Period Tracking guide the design started from, in its order; 14+ extensions (MODEL.md). */
export const BUILTIN_SYMPTOMS: readonly VocabEntry[] = [
  { id: "431416001", label: "Menstrual cramp", source: "guide" },
  { id: "161891005", label: "Backache", source: "guide" },
  { id: "25064002", label: "Headache", source: "guide" },
  { id: "37796009", label: "Migraine", source: "guide" },
  { id: "271681002", label: "Stomach ache", source: "guide" },
  { id: "422587007", label: "Nausea", source: "guide" },
  { id: "55222007", label: "Breast tenderness", source: "guide" },
  { id: "43548008", label: "Ovulation pain", source: "guide" },
  { id: "84229001", label: "Fatigue", source: "guide" },
  { id: "116289008", label: "Abdominal bloating", source: "guide" },
  { id: "366979004", label: "Depressed mood", source: "guide" },
  { id: "55929007", label: "Feeling irritable", source: "guide" },
  { id: "73595000", label: "Stress", source: "guide" },
  { id: "71315007", label: "Dyspareunia", source: "guide" },
  { id: "11381005", label: "Acne", source: "HealthKit acne; Clue; Flo; drip" },
  { id: "30473006", label: "Pain in pelvis", source: "HealthKit pelvicPain" },
  { id: "279039007", label: "Low back pain", source: "HealthKit lowerBackPain" },
  { id: "53430007", label: "Pain of breast", source: "HealthKit breastPain" },
  { id: "18963009", label: "Mood swings", source: "HealthKit moodChanges; Flo" },
  { id: "48694002", label: "Anxiety", source: "Flo; drip; Clue" },
  { id: "62315008", label: "Diarrhea", source: "HealthKit diarrhea; Clue; Flo" },
  { id: "14760008", label: "Constipation", source: "HealthKit constipation; Clue; Flo" },
  { id: "404640003", label: "Dizziness", source: "HealthKit dizziness" },
  { id: "248132003", label: "Craving for food or drink", source: "Clue cravings; Flo" },
  { id: "289532003", label: "Passing clots vaginally", source: "Flo blood clots" },
  { id: k(SYS.proposed, "hot-flash"), label: "Hot flash (cause not stated)", source: "HealthKit hotFlashes" },
  { id: "42984000", label: "Night sweats", source: "HealthKit nightSweats" },
  { id: "193462001", label: "Insomnia", source: "Flo insomnia; HealthKit sleepChanges (partial)" },
  { id: "31908003", label: "Vaginal dryness", source: "HealthKit vaginalDryness" },
  { id: "80313002", label: "Palpitations", source: "HealthKit rapidPoundingOrFlutteringHeartbeat" },
  { id: "165232002", label: "Urinary incontinence", source: "HealthKit bladderIncontinence" },
  { id: "225038006", label: "Memory lapses", source: "HealthKit memoryLapse" },
  { id: "56317004", label: "Alopecia (hair loss)", source: "HealthKit hairLoss" },
  { id: "58436003", label: "Increased libido", source: "Clue / Flo sex drive high" },
  { id: "8357008", label: "Reduced libido", source: "Clue / Flo sex drive low" },
];
/** Built-in medications: SNOMED CT medicinal-product concepts. Any other medication is an escape (RxNorm, SNOMED, …). */
export const BUILTIN_MEDICATIONS: readonly VocabEntry[] = [
  { id: "38268001", label: "Ibuprofen-containing product", source: "analgesic" },
  { id: "11847009", label: "Naproxen-containing product", source: "analgesic (dysmenorrhea)" },
  { id: "90332006", label: "Acetaminophen-containing product", source: "analgesic" },
  { id: "34364009", label: "Mefenamic acid-containing product", source: "dysmenorrhea / HMB" },
  { id: "109006003", label: "Tranexamic acid-containing product", source: "heavy menstrual bleeding" },
  { id: "30729008", label: "Iron-containing product", source: "iron supplement (HMB)" },
  { id: "6247001", label: "Folic acid-containing product", source: "preconception supplement" },
];
/**
 * Built-in conditions the person reports (Condition.code). Pending clinical review:
 * chosen as the main explanations of a bleeding pattern (PALM-COEIN plus endocrine
 * causes and menopausal status); see MODEL.md.
 */
export const BUILTIN_CONDITIONS: readonly VocabEntry[] = [
  { id: "237055002", label: "Polycystic ovary syndrome", source: "ovulatory dysfunction (Teede 2023)" },
  { id: "95315005", label: "Uterine leiomyoma (fibroids)", source: "PALM-COEIN L" },
  { id: "784314006", label: "Uterine adenomyosis", source: "PALM-COEIN A" },
  { id: "1237359009", label: "Endometrial polyp", source: "PALM-COEIN P" },
  { id: "129103003", label: "Endometriosis", source: "dysmenorrhea (ESHRE 2022)" },
  { id: "128105004", label: "von Willebrand disorder", source: "~13% of HMB (Shankar 2004)" },
  { id: "64779008", label: "Blood coagulation disorder", source: "PALM-COEIN C" },
  { id: "87522002", label: "Iron deficiency anemia", source: "consequence of HMB" },
  { id: "40930008", label: "Hypothyroidism", source: "Krassas 2010" },
  { id: "34486009", label: "Hyperthyroidism", source: "Krassas 2010" },
  { id: "237662005", label: "Hyperprolactinemia", source: "Melmed 2011" },
  { id: "237788002", label: "Premature ovarian insufficiency", source: "ESHRE 2024" },
  { id: "237120002", label: "Hypothalamic amenorrhea", source: "Gordon 2017" },
  { id: "161541000119104", label: "Perimenopausal state", source: "STRAW+10" },
  { id: "76498008", label: "Postmenopausal state", source: "STRAW+10" },
];
export const SYMPTOM_INDEX = new Map(BUILTIN_SYMPTOMS.map((e, i) => [e.id, i]));
export const CONDITION_INDEX = new Map(BUILTIN_CONDITIONS.map((e, i) => [e.id, i]));
export const compareCondition = compareConcepts(CONDITION_INDEX);
export const MEDICATION_INDEX = new Map(BUILTIN_MEDICATIONS.map((e, i) => [e.id, i]));
export const compareSymptom = compareConcepts(SYMPTOM_INDEX);
export const compareMedication = compareConcepts(MEDICATION_INDEX);

/** Readable built-in symptom keywords, index-aligned (0..34) with `BUILTIN_SYMPTOMS`. */
export const SYMPTOM_KIND = [
  "menstrual-cramp", "backache", "headache", "migraine", "stomach-ache", "nausea", "breast-tenderness", "ovulation-pain", "fatigue", "bloating",
  "depressed-mood", "irritable", "stress", "dyspareunia", "acne", "pelvic-pain", "low-back-pain", "breast-pain", "mood-swings", "anxiety",
  "diarrhea", "constipation", "dizziness", "food-craving", "vaginal-clots", "hot-flash", "night-sweats", "insomnia", "vaginal-dryness", "palpitations",
  "urinary-incontinence", "memory-lapses", "hair-loss", "increased-libido", "reduced-libido",
] as const;
export const SYMPTOM_KEY_BY_KIND = Object.fromEntries(
  SYMPTOM_KIND.map((kind, i) => [kind, BUILTIN_SYMPTOMS[i].id]),
) as Record<(typeof SYMPTOM_KIND)[number], ConceptKey>;
export const SYMPTOM_KIND_BY_KEY = new Map<ConceptKey, (typeof SYMPTOM_KIND)[number]>(
  SYMPTOM_KIND.map((kind, i) => [BUILTIN_SYMPTOMS[i].id, kind]),
);

/** Readable built-in medication keywords, index-aligned (0..6) with `BUILTIN_MEDICATIONS`. */
export const MEDICATION_KIND = [
  "ibuprofen", "naproxen", "acetaminophen", "mefenamic-acid", "tranexamic-acid", "iron", "folic-acid",
] as const;
export const MEDICATION_KEY_BY_KIND = Object.fromEntries(
  MEDICATION_KIND.map((kind, i) => [kind, BUILTIN_MEDICATIONS[i].id]),
) as Record<(typeof MEDICATION_KIND)[number], ConceptKey>;
export const MEDICATION_KIND_BY_KEY = new Map<ConceptKey, (typeof MEDICATION_KIND)[number]>(
  MEDICATION_KIND.map((kind, i) => [BUILTIN_MEDICATIONS[i].id, kind]),
);

/** Readable built-in condition keywords, index-aligned (0..14) with `BUILTIN_CONDITIONS`. */
export const CONDITION_KIND = [
  "pcos", "uterine-fibroids", "adenomyosis", "endometrial-polyp", "endometriosis",
  "von-willebrand-disorder", "coagulation-disorder", "iron-deficiency-anemia",
  "hypothyroidism", "hyperthyroidism", "hyperprolactinemia", "premature-ovarian-insufficiency",
  "hypothalamic-amenorrhea", "perimenopause", "postmenopause",
] as const;
export const CONDITION_KEY_BY_KIND = Object.fromEntries(
  CONDITION_KIND.map((kind, i) => [kind, BUILTIN_CONDITIONS[i].id]),
) as Record<(typeof CONDITION_KIND)[number], ConceptKey>;
export const CONDITION_KIND_BY_KEY = new Map<ConceptKey, (typeof CONDITION_KIND)[number]>(
  CONDITION_KIND.map((kind, i) => [BUILTIN_CONDITIONS[i].id, kind]),
);

/** Built-in interval kinds as (Observation.code, value) pairs. Contraception values are LOINC FPAR answers (LL4578-2). */
const LA = (c: string) => ({ code: k(OBS.contraception.system, OBS.contraception.code), value: k(SYS.loinc, c) });
export const INTERVAL_CODE: Record<(typeof INTERVAL_KIND)[number], { code: ConceptKey; value: ConceptKey }> = {
  none: LA("LA137-2"), "combined-pill": LA("LA27908-5"), "progestin-pill": LA("LA27909-3"), patch: LA("LA16581-3"),
  ring: LA("LA27911-9"), injection: LA("LA27907-7"), implant: LA("LA27901-0"), "hormonal-iud": LA("LA27902-8"),
  "copper-iud": LA("LA27903-6"), "iud-unspecified": LA("LA27904-4"), condom: LA("LA27912-7"),
  "fertility-awareness": LA("LA27918-4"), "lactational-amenorrhea": LA("LA27919-2"),
  pregnant: { code: k(SYS.loinc, "82810-3"), value: k(SYS.loinc, "LA15173-0") },
  breastfeeding: { code: k(SYS.loinc, "63895-7"), value: k(SYS.loinc, "LA29252-6") },
};
/** Built-in procedures (Procedure.code). */
export const PROCEDURE_CODE: Record<(typeof PROCEDURE)[number], ConceptKey> = {
  "iud-insertion": "65200003", "iud-removal": "1263416007", "implant-insertion": "169553002",
  "implant-removal": "301807007", "emergency-contraception": "1372819003",
  hysterectomy: "236886002", "endometrial-ablation": "265060005", oophorectomy: "83152002", "bilateral-oophorectomy": "76876009",
  myomectomy: "42010004", "d-and-c": "11401008", polypectomy: "236884004", "uterine-artery-embolization": "312138002",
};

/**
 * Concepts that are part of a built-in vocabulary: their displays are canonical
 * (never carried on the wire; optional `display` on input is stripped in canonical form,
 * and `CodeableConcept.text` is forbidden on them).
 */
export const BUILTIN_CONCEPTS: Set<ConceptKey> = new Set([
  ...BUILTIN_SYMPTOMS.map((e) => e.id), ...BUILTIN_MEDICATIONS.map((e) => e.id),
  ...Object.values(LEVELS).flat(), ...Object.values(FLOW_VALUE),
  ...Object.values(INTERVAL_CODE).flatMap((x) => [x.code, x.value]),
  ...Object.values(PROCEDURE_CODE),
  ...BUILTIN_CONDITIONS.map((e) => e.id),
  ...QUESTION_NAMES.flatMap((q) => answerNames(q).map((a) => answerKey(q, a)!)),
  conceptKey(EXCLUDED_COMP.system, EXCLUDED_COMP.code), conceptKey(EXCLUDE_REASON_COMP.system, EXCLUDE_REASON_COMP.code),
  ...Object.values(EXCLUDE_REASON_KEY),
  ...RESERVED_SERIES_CODES,
  conceptKey(VITAL_SIGNS.system, VITAL_SIGNS.code),
]);
export const BUILTIN_DISPLAY_KEYS: ReadonlySet<ConceptKey> = BUILTIN_CONCEPTS;
export const isBuiltinDisplayKey = (key: ConceptKey): boolean => BUILTIN_CONCEPTS.has(key);

/**
 * Official verified `Coding.display` strings for every built-in concept in `BUILTIN_CONCEPTS`
 * (all <= 128 chars per `shc2-cycle-log-coding`, hydrated by decoder at 0 extra wire bytes).
 * Sources: `codes-verified.json` (tx.fhir.org/r4 LOINC 2.83 & SNOMED CT 20260701; LOINC SHORTNAME
 * for `64700-8` whose Long Common Name is 207 chars), `CodeSystem-cycle-log.json`, and HL7 R4.
 */
export const BUILTIN_DISPLAY: ReadonlyMap<ConceptKey, string> = new Map<ConceptKey, string>([
  // CodeSystem/cycle-log (47 concepts)
  [k(SYS.proposed, "basal-body-temperature"), "Basal body temperature"],
  [k(SYS.proposed, "cervical-mucus"), "Cervical mucus quality (self-observed)"],
  [k(SYS.proposed, "contraceptive-pill-taken"), "Contraceptive pill taken (self-reported)"],
  [k(SYS.proposed, "energy-energized"), "Energized"],
  [k(SYS.proposed, "energy-exhausted"), "Exhausted"],
  [k(SYS.proposed, "energy-high"), "High energy"],
  [k(SYS.proposed, "energy-level"), "Self-rated energy level (4-point)"],
  [k(SYS.proposed, "energy-low"), "Low energy"],
  [k(SYS.proposed, "estrogen-surge"), "Estrogen rise detected, no LH surge"],
  [k(SYS.proposed, "exclude-alcohol"), "Alcohol"],
  [k(SYS.proposed, "exclude-fever"), "Fever or illness"],
  [k(SYS.proposed, "exclude-late-wake"), "Unusual wake time"],
  [k(SYS.proposed, "exclude-medication"), "Medication effect"],
  [k(SYS.proposed, "exclude-other"), "Other disturbance"],
  [k(SYS.proposed, "exclude-poor-sleep"), "Poor or disrupted sleep"],
  [k(SYS.proposed, "exclude-stress"), "Stress"],
  [k(SYS.proposed, "exclude-travel"), "Travel or time-zone shift"],
  [k(SYS.proposed, "flow-heavy"), "Heavy flow"],
  [k(SYS.proposed, "flow-light"), "Light flow"],
  [k(SYS.proposed, "flow-moderate"), "Moderate flow"],
  [k(SYS.proposed, "flow-none"), "No flow"],
  [k(SYS.proposed, "flow-spotting"), "Spotting"],
  [k(SYS.proposed, "hot-flash"), "Hot flash"],
  [k(SYS.proposed, "menstrual-bleeding"), "Menstrual bleeding"],
  [k(SYS.proposed, "menstrual-flow"), "Patient-reported menstrual flow category"],
  [k(SYS.proposed, "menstrual-fluid-volume"), "Menstrual fluid volume collected (measured)"],
  [k(SYS.proposed, "mood-valence"), "Self-rated mood valence (7-point)"],
  [k(SYS.proposed, "mucus-creamy"), "Creamy"],
  [k(SYS.proposed, "mucus-dry"), "Dry"],
  [k(SYS.proposed, "mucus-egg-white"), "Egg white"],
  [k(SYS.proposed, "mucus-sticky"), "Sticky"],
  [k(SYS.proposed, "mucus-watery"), "Watery"],
  [k(SYS.proposed, "nightly-skin-temperature"), "Nightly skin temperature (wearable, absolute)"],
  [k(SYS.proposed, "no-sexual-intercourse"), "No sexual intercourse (explicitly recorded)"],
  [k(SYS.proposed, "ovulation-test"), "Home urine ovulation test result"],
  [k(SYS.proposed, "pdg-test"), "Home urine progesterone metabolite (PdG) test result"],
  [k(SYS.proposed, "reading-excluded"), "Reading excluded from baseline/shift"],
  [k(SYS.proposed, "reading-exclusion-reason"), "Reason reading was excluded"],
  [k(SYS.proposed, "skin-temperature-deviation"), "Nightly skin temperature deviation from personal baseline (wearable)"],
  [k(SYS.proposed, "symptom"), "Symptom"],
  [k(SYS.proposed, "valence-neutral"), "Neutral"],
  [k(SYS.proposed, "valence-pleasant"), "Pleasant"],
  [k(SYS.proposed, "valence-slightly-pleasant"), "Slightly pleasant"],
  [k(SYS.proposed, "valence-slightly-unpleasant"), "Slightly unpleasant"],
  [k(SYS.proposed, "valence-unpleasant"), "Unpleasant"],
  [k(SYS.proposed, "valence-very-pleasant"), "Very pleasant"],
  [k(SYS.proposed, "valence-very-unpleasant"), "Very unpleasant"],
  // LOINC (41 concepts)
  [k(SYS.loinc, "2106-3"), "Choriogonadotropin [Presence] in Urine"],
  [k(SYS.loinc, "63888-2"), "Age at first menstrual period"],
  [k(SYS.loinc, "63889-0"), "Have you had a menstrual period within the last year [PhenX]"],
  [k(SYS.loinc, "63895-7"), "Breastfeeding status"],
  [k(SYS.loinc, "64700-8"), "Menstrual cycle typical days PhenX"],
  [k(SYS.loinc, "64701-6"), "Have your menstrual periods stopped permanently [PhenX]"],
  [k(SYS.loinc, "64702-4"), "How old were you when your periods stopped [PhenX]"],
  [k(SYS.loinc, "65930-0"), "Over the past 3 months, how many menstrual periods have you missed [EDDS]"],
  [k(SYS.loinc, "72514-3"), "Pain severity - 0-10 verbal numeric rating [Score] - Reported"],
  [k(SYS.loinc, "82810-3"), "Pregnancy status"],
  [k(SYS.loinc, "8659-5"), "Birth control method - Reported"],
  [k(SYS.loinc, "92656-8"), "Number of menstrual periods per year"],
  [k(SYS.loinc, "93832-4"), "Sleep duration"],
  [k(SYS.loinc, "LA12688-0"), "Don't know"],
  [k(SYS.loinc, "LA12693-0"), "Not sure"],
  [k(SYS.loinc, "LA137-2"), "None"],
  [k(SYS.loinc, "LA14649-0"), "Less than 21 days"],
  [k(SYS.loinc, "LA14650-8"), "21-25 days"],
  [k(SYS.loinc, "LA14651-6"), "26-32 days"],
  [k(SYS.loinc, "LA14652-4"), "33-35 days"],
  [k(SYS.loinc, "LA14653-2"), "36-90 days"],
  [k(SYS.loinc, "LA14654-0"), "More than 90 days"],
  [k(SYS.loinc, "LA14655-7"), "Too variable to say"],
  [k(SYS.loinc, "LA14656-5"), "Yes, no menstrual periods"],
  [k(SYS.loinc, "LA14657-3"), "Yes, but have periods now due to female hormones"],
  [k(SYS.loinc, "LA15173-0"), "Pregnant"],
  [k(SYS.loinc, "LA16581-3"), "Contraceptive patch"],
  [k(SYS.loinc, "LA27901-0"), "Implantable rod"],
  [k(SYS.loinc, "LA27902-8"), "IUD with Progestin"],
  [k(SYS.loinc, "LA27903-6"), "IUD copper"],
  [k(SYS.loinc, "LA27904-4"), "IUD unspecified"],
  [k(SYS.loinc, "LA27907-7"), "Injectables"],
  [k(SYS.loinc, "LA27908-5"), "Combined oral contraceptive pills"],
  [k(SYS.loinc, "LA27909-3"), "Progestin only contraceptive pills"],
  [k(SYS.loinc, "LA27911-9"), "Vaginal ring"],
  [k(SYS.loinc, "LA27912-7"), "Male condom"],
  [k(SYS.loinc, "LA27918-4"), "Fertility awareness-based methods"],
  [k(SYS.loinc, "LA27919-2"), "Lactational amenorrhea method"],
  [k(SYS.loinc, "LA29252-6"), "Currently breastfeeding"],
  [k(SYS.loinc, "LA32-8"), "No"],
  [k(SYS.loinc, "LA33-6"), "Yes"],
  // SNOMED CT (76 concepts)
  ["10828004", "Positive"],
  ["109006003", "Tranexamic acid-containing product"],
  ["11381005", "Acne"],
  ["11401008", "Dilation and curettage of uterus"],
  ["116289008", "Abdominal bloating"],
  ["11847009", "Naproxen-containing product"],
  ["1237359009", "Endometrial polyp"],
  ["1263416007", "Removal of intrauterine contraceptive device"],
  ["128105004", "von Willebrand disorder"],
  ["129103003", "Endometriosis"],
  ["1372819003", "Administration of postcoital oral contraceptive"],
  ["14760008", "Constipation"],
  ["161541000119104", "Perimenopausal state"],
  ["161891005", "Backache"],
  ["165232002", "Urinary incontinence"],
  ["169553002", "Implantation of subcutaneous contraceptive"],
  ["18963009", "Mood swings"],
  ["193462001", "Insomnia"],
  ["225038006", "Memory lapses"],
  ["2314005", "Unprotected sexual intercourse"],
  ["236884004", "Excision of uterine polyp"],
  ["236886002", "Hysterectomy"],
  ["237055002", "Polycystic ovary syndrome"],
  ["237120002", "Hypothalamic amenorrhea"],
  ["237662005", "Hyperprolactinemia"],
  ["237788002", "Premature ovarian insufficiency"],
  ["248132003", "Craving for food or drink"],
  ["25064002", "Headache"],
  ["260385009", "Negative"],
  ["265060005", "Endometrial ablation"],
  ["271681002", "Stomach ache"],
  ["279039007", "Low back pain"],
  ["289532003", "Passing clots vaginally"],
  ["301807007", "Removal of subcutaneous contraceptive implant"],
  ["30473006", "Pain in pelvis"],
  ["30729008", "Iron-containing product"],
  ["312138002", "Embolization of uterine artery"],
  ["31908003", "Vaginal dryness"],
  ["34364009", "Mefenamic acid-containing product"],
  ["34486009", "Hyperthyroidism"],
  ["364316005", "Sexual intercourse observable"],
  ["366979004", "Depressed mood"],
  ["37796009", "Migraine"],
  ["38268001", "Ibuprofen-containing product"],
  ["404640003", "Dizziness"],
  ["40930008", "Hypothyroidism"],
  ["42010004", "Uterine myomectomy"],
  ["422587007", "Nausea"],
  ["42984000", "Night sweats"],
  ["431416001", "Menstrual cramp"],
  ["43548008", "Mittelschmerz"],
  ["48694002", "Anxiety"],
  ["53430007", "Pain of breast"],
  ["55222007", "Tenderness of breast"],
  ["55929007", "Feeling irritable"],
  ["56317004", "Alopecia"],
  ["58436003", "Increased libido"],
  ["62315008", "Diarrhea"],
  ["6247001", "Folic acid-containing product"],
  ["63537005", "Protected sexual intercourse"],
  ["64779008", "Blood coagulation disorder"],
  ["65200003", "Insertion of intrauterine contraceptive device"],
  ["70256003", "Sexual intercourse - finding"],
  ["71315007", "Dyspareunia"],
  ["73595000", "Stress"],
  ["76498008", "Postmenopausal state"],
  ["76876009", "Excision of bilateral ovaries"],
  ["784314006", "Uterine adenomyosis"],
  ["80313002", "Palpitations"],
  ["82334004", "Indeterminate"],
  ["83152002", "Oophorectomy"],
  ["8357008", "Reduced libido"],
  ["84229001", "Fatigue"],
  ["87522002", "Iron deficiency anemia"],
  ["90332006", "Acetaminophen-containing product"],
  ["95315005", "Uterine leiomyoma"],
  // Observation category (1 concept)
  [k(SYS.obsCat, "vital-signs"), "Vital Signs"],
]);
export const builtinDisplay = (key: ConceptKey): string | undefined => BUILTIN_DISPLAY.get(key);
