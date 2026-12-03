/**
 * vocab.ts — the codes this viewer recognises and the labels it shows.
 *
 * Self-contained on purpose: the viewer is a receiver of Bundles, so it carries
 * its own copy of the codes of the cycle.fhir.me guide and of the cycle-year
 * mapping (dense-qr/codecs/cycle-year, MAPPING.md) rather than importing the
 * codec's sources. test/transform.test.ts checks that every sample Bundle is
 * read with nothing left over, so drift between the two shows up as a failure.
 *
 * A code outside these tables is never dropped: it is shown with the display the
 * Bundle carries, or as "Unrecognised code <system> <code>".
 */

/** URL of the cycle-year proposed CodeSystem (the codec's vocab.ts CYCLE_YEAR_CS). The only place it is spelled out here. */
export const CYCLE_YEAR_CS = "https://shc2-poc.smarthealth.cards/CodeSystem/cycle-year";
/** Earlier URLs of the same CodeSystem; Bundles that still use them are read as if they used CYCLE_YEAR_CS. */
const FORMER_CYCLE_YEAR_CS = ["https://codex.smarthealth.cards/CodeSystem/cycle-year", "https://example.org/fhir/CodeSystem/cycle-proposed"];

export const SYS = {
  sct: "http://snomed.info/sct",
  loinc: "http://loinc.org",
  rxnorm: "http://www.nlm.nih.gov/research/umls/rxnorm",
  ucum: "http://unitsofmeasure.org",
  cycle: "https://cycle.fhir.me/CodeSystem/cycle",
  proposed: CYCLE_YEAR_CS,
  atc: "http://www.whocc.no/atc",
  icd10cm: "http://hl7.org/fhir/sid/icd-10-cm",
  ndc: "http://hl7.org/fhir/sid/ndc",
} as const;

export const key = (system: string | undefined, code: string | undefined) =>
  `${system && FORMER_CYCLE_YEAR_CS.includes(system) ? CYCLE_YEAR_CS : system ?? ""}|${code ?? ""}`;
const sct = (c: string) => key(SYS.sct, c);
const loinc = (c: string) => key(SYS.loinc, c);
const cyc = (c: string) => key(SYS.cycle, c);
const prop = (c: string) => key(SYS.proposed, c);

const SYSTEM_NAMES: Record<string, string> = {
  [SYS.sct]: "SNOMED CT", [SYS.loinc]: "LOINC", [SYS.rxnorm]: "RxNorm", [SYS.ucum]: "UCUM", [SYS.cycle]: "cycle.fhir.me",
  [SYS.proposed]: "cycle-year", [SYS.atc]: "ATC", [SYS.icd10cm]: "ICD-10-CM", [SYS.ndc]: "NDC",
};
export const systemName = (s: string | undefined) => (s ? SYSTEM_NAMES[s] ?? s : "no system");

/* ---------- Observation.code of each recognised category ---------- */

export const OBS = {
  window: prop("tracking-window"),
  bleeding: cyc("menstrual-bleeding"),
  flow: cyc("menstrual-flow"),
  symptom: cyc("symptom"),
  symptomLoinc: loinc("75325-1"), // used by older cycle.fhir.me examples
  pain: loinc("72514-3"),
  bbt: loinc("8310-5"),
  mucus: prop("cervical-mucus"),
  ovulationTest: prop("ovulation-test"),
  pdgTest: prop("pdg-test"),
  pregnancyTest: loinc("2106-3"),
  sex: sct("364316005"),
  mood: prop("mood-valence"),
  energy: prop("energy-level"),
  sleep: loinc("93832-4"),
  pill: prop("contraceptive-pill-taken"),
  medicationTaken: loinc("8677-7"),
  medicationMissed: sct("1269470004"),
  procedure: loinc("67803-7"),
  contraception: loinc("8659-5"),
  pregnancy: loinc("82810-3"),
  lactation: loinc("63895-7"),
} as const;

/* ---------- value tables ---------- */

export const FLOW_LEVEL = new Map<string, number>([[cyc("flow-none"), 0], [cyc("flow-spotting"), 1], [cyc("flow-light"), 2], [cyc("flow-moderate"), 3], [cyc("flow-heavy"), 4]]);
export const FLOW_NAMES = ["No flow", "Spotting", "Light", "Moderate", "Heavy"];

export const MUCUS_ORDER = ["dry", "sticky", "creamy", "watery", "egg-white"] as const;
export type Mucus = (typeof MUCUS_ORDER)[number];
export type OvTest = "negative" | "lh-surge" | "estrogen-surge" | "indeterminate";
export type TestResult = "negative" | "positive" | "indeterminate";
export type Sex = "none" | "protected" | "unprotected" | "unspecified";

const NEG = sct("260385009"), POS = sct("10828004"), IND = sct("82334004");
export const MUCUS_OF = new Map<string, Mucus>(MUCUS_ORDER.map((m) => [prop(`mucus-${m}`), m]));
export const OVTEST_OF = new Map<string, OvTest>([[NEG, "negative"], [POS, "lh-surge"], [prop("estrogen-surge"), "estrogen-surge"], [IND, "indeterminate"]]);
export const TEST_OF = new Map<string, TestResult>([[NEG, "negative"], [POS, "positive"], [IND, "indeterminate"]]);
export const SEX_OF = new Map<string, Sex>([[prop("no-sexual-intercourse"), "none"], [sct("63537005"), "protected"], [sct("2314005"), "unprotected"], [sct("70256003"), "unspecified"]]);
const MOOD_CODES = ["very-unpleasant", "unpleasant", "slightly-unpleasant", "neutral", "slightly-pleasant", "pleasant", "very-pleasant"];
/** mood 1 (very unpleasant) .. 7 (very pleasant) */
export const MOOD_OF = new Map(MOOD_CODES.map((m, i) => [prop(`valence-${m}`), i + 1]));
/** energy 1 (exhausted) .. 4 (energized) */
export const ENERGY_OF = new Map(["exhausted", "low", "high", "energized"].map((e, i) => [prop(`energy-${e}`), i + 1]));

export const MUCUS_NAMES: Record<Mucus, string> = { dry: "Dry", sticky: "Sticky", creamy: "Creamy", watery: "Watery", "egg-white": "Egg white" };
export const OVTEST_NAMES: Record<OvTest, string> = { negative: "Negative", "lh-surge": "LH surge (positive)", "estrogen-surge": "Estrogen rise, no LH surge", indeterminate: "Indeterminate" };
export const TEST_NAMES: Record<TestResult, string> = { negative: "Negative", positive: "Positive", indeterminate: "Indeterminate" };
export const SEX_NAMES: Record<Sex, string> = { none: "None (explicitly recorded)", protected: "Protected", unprotected: "Unprotected", unspecified: "Protection not stated" };
export const MOOD_NAMES = ["", "Very unpleasant", "Unpleasant", "Slightly unpleasant", "Neutral", "Slightly pleasant", "Pleasant", "Very pleasant"];
export const ENERGY_NAMES = ["", "Exhausted", "Low", "High", "Energized"];

/* ---------- symptom and medication labels ---------- */

const LABELS = new Map<string, string>([
  // the guide's CommonTrackerSymptomsVS, then the cycle-year built-in extensions
  [sct("431416001"), "Menstrual cramp"], [sct("161891005"), "Backache"], [sct("25064002"), "Headache"], [sct("37796009"), "Migraine"],
  [sct("271681002"), "Stomach ache"], [sct("422587007"), "Nausea"], [sct("55222007"), "Breast tenderness"], [sct("43548008"), "Ovulation pain"],
  [sct("84229001"), "Fatigue"], [sct("116289008"), "Abdominal bloating"], [sct("366979004"), "Depressed mood"], [sct("55929007"), "Feeling irritable"],
  [sct("73595000"), "Stress"], [sct("71315007"), "Dyspareunia"], [sct("11381005"), "Acne"], [sct("30473006"), "Pain in pelvis"],
  [sct("279039007"), "Low back pain"], [sct("53430007"), "Pain of breast"], [sct("18963009"), "Mood swings"], [sct("48694002"), "Anxiety"],
  [sct("62315008"), "Diarrhea"], [sct("14760008"), "Constipation"], [sct("404640003"), "Dizziness"], [sct("248132003"), "Food craving"],
  [sct("289532003"), "Passing clots"], [prop("hot-flash"), "Hot flash"], [sct("42984000"), "Night sweats"], [sct("193462001"), "Insomnia"],
  [sct("31908003"), "Vaginal dryness"], [sct("80313002"), "Palpitations"], [sct("165232002"), "Urinary incontinence"], [sct("225038006"), "Memory lapses"],
  [sct("56317004"), "Hair loss"], [sct("58436003"), "Increased libido"], [sct("8357008"), "Reduced libido"],
  // medications (SNOMED CT medicinal products)
  [sct("38268001"), "Ibuprofen"], [sct("11847009"), "Naproxen"], [sct("90332006"), "Acetaminophen"], [sct("34364009"), "Mefenamic acid"],
  [sct("109006003"), "Tranexamic acid"], [sct("30729008"), "Iron"], [sct("6247001"), "Folic acid"],
  // Displays looked up on tx.fhir.org for codes the cycle-year samples send as escapes
  // (snapshot of codecs/cycle-year/codes-verified.json, checked 2026-12-03).
  [sct("34363003"), "Pruritus of vagina"], [sct("399939002"), "Hirsutism"], [sct("109081006"), "Metformin"], [sct("57676002"), "Pain of joint"],
  [sct("68962001"), "Muscle pain"], [sct("422400008"), "Vomiting"], [sct("255604002"), "Mild"], [sct("6736007"), "Moderate"], [sct("24484000"), "Severe"],
  [sct("143661000119109"), "Non-menopausal hot flash"], [sct("703737005"), "Ulipristal"],
  [key(SYS.rxnorm, "197805"), "Ibuprofen 400 mg tablet"], [key(SYS.rxnorm, "849574"), "Naproxen sodium 220 mg tablet"],
  [key(SYS.rxnorm, "198741"), "Magnesium oxide 400 mg tablet"], [key(SYS.rxnorm, "313161"), "Sumatriptan 50 mg tablet"],
  [key(SYS.rxnorm, "1368932"), "Riboflavin 400 mg tablet"],
  [loinc("41950-7"), "Steps in 24 hours"],
]);

/** Label for a coding: this viewer's table, else the Bundle's display, else null. */
export function labelOf(system: string | undefined, code: string | undefined, display?: string): string | null {
  return LABELS.get(key(system, code)) ?? (display || null);
}
export const unknownLabel = (system: string | undefined, code: string | undefined) => `Unrecognised code ${systemName(system)} ${code ?? "(none)"}`;
/** Is this coding in the viewer's own table (as opposed to labelled only by the Bundle, or not at all)? */
export const isKnown = (system: string | undefined, code: string | undefined) => LABELS.has(key(system, code));

/* ---------- intervals and procedures ---------- */

export type IntervalGroup = "contraception" | "pregnancy" | "lactation" | "other";
export interface IntervalDef { kind: string; group: IntervalGroup; label: string; hormonalWithdrawal: boolean }

const CONTRACEPTION: [string, string, string][] = [
  ["none", "LA137-2", "No contraception"], ["combined-pill", "LA27908-5", "Combined pill"], ["progestin-pill", "LA27909-3", "Progestin-only pill"],
  ["patch", "LA16581-3", "Contraceptive patch"], ["ring", "LA27911-9", "Vaginal ring"], ["injection", "LA27907-7", "Injectable"],
  ["implant", "LA27901-0", "Implant"], ["hormonal-iud", "LA27902-8", "Hormonal IUD"], ["copper-iud", "LA27903-6", "Copper IUD"],
  ["iud-unspecified", "LA27904-4", "IUD (type not stated)"], ["condom", "LA27912-7", "Condoms"],
  ["fertility-awareness", "LA27918-4", "Fertility awareness method"], ["diaphragm-cap", "LA27913-5", "Diaphragm or cervical cap"], ["lactational-amenorrhea", "LA27919-2", "Lactational amenorrhea method"],
];
/** "(Observation.code key)=(value key)" -> interval definition */
export const INTERVAL_OF = new Map<string, IntervalDef>([
  ...CONTRACEPTION.map(([kind, la, label]): [string, IntervalDef] => [`${OBS.contraception}=${loinc(la)}`, {
    kind, group: "contraception", label,
    // methods used in cycles with a hormone-free week: bleeds on them are withdrawal bleeds
    hormonalWithdrawal: kind === "combined-pill" || kind === "patch" || kind === "ring",
  }]),
  [`${OBS.pregnancy}=${loinc("LA15173-0")}`, { kind: "pregnant", group: "pregnancy", label: "Pregnant", hormonalWithdrawal: false }],
  [`${OBS.lactation}=${loinc("LA29252-6")}`, { kind: "lactating", group: "lactation", label: "Breastfeeding", hormonalWithdrawal: false }],
]);
export const INTERVAL_GROUP_OF_CODE = new Map<string, IntervalGroup>([[OBS.contraception, "contraception"], [OBS.pregnancy, "pregnancy"], [OBS.lactation, "lactation"]]);

export const PROCEDURE_OF = new Map<string, { kind: string; label: string }>([
  [sct("65200003"), { kind: "iud-insertion", label: "IUD inserted" }],
  [sct("1263416007"), { kind: "iud-removal", label: "IUD removed" }],
  [sct("169553002"), { kind: "implant-insertion", label: "Implant inserted" }],
  [sct("301807007"), { kind: "implant-removal", label: "Implant removed" }],
  [sct("1372819003"), { kind: "emergency-contraception", label: "Emergency contraception" }],
]);
