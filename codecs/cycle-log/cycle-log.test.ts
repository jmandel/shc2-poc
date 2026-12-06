import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  BLEEDING, BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CONDITION_KIND, CONDITION_STATUS, ENERGY, INTERVAL_KIND, LIMITS, MAX_DAYS, MED_STATUS,
  MEDICATION_KIND, MOOD, MUCUS, OBS, OVULATION_TEST, PILL_LOG, PROCEDURE, QUESTIONS, QUESTION_NAMES, R4_VITAL_SIGN_CODES, SEX, SYMPTOM_KEY_BY_KIND,
  SYMPTOM_KIND, SYS, TEST_RESULT, addDays, answerNames, ccToKey, conceptKey, datePart, datedSpan, emptyModel, errors, fromDecimalParts, fromHundredths,
  isCodedQuestion, isConceptId, isDate, keyToCoding, normalize, parseConcept, perDaySeries, toHundredths, validate, validateJson,
  type CodeableConcept, type ConditionKind, type CustomSeries, type CycleLog, type MedEntry, type MedicationKind, type ObservationEntry,
  type ShlInput, type SymptomKind, type TempEntry,
} from "./model-lib.ts";
import { SUBJECT, SUBSETTED, KEY_ORDER, PROFILE_URL, fromBundle, profileNameOf, stringify, stringifyCardContents, toBundle, toCardContents } from "./to-bundle.ts";
import { callCodecExport } from "../../src/host.ts";
import { SAMPLES, coarsen, generate, rng, PERSONAS } from "./sample.ts";
import { CALENDAR_YEAR_ICS } from "./calendar-sample.ts";
import { goldenNow } from "./golden.ts";
import { checkBundle, loadDefs, DEFAULT_DEF_FILES } from "./r4-structure.ts";
import { CROSS_FIELD_RULES, buildSchema } from "./make-schema.ts";
import { compile } from "./json-schema-lite.ts";

const cycleLogMod = await WebAssembly.compile(
  new Uint8Array(await Bun.file(new URL("./cycle-log.wasm", import.meta.url)).arrayBuffer()),
);
const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;

/** The JSON Schema as a checker of parsed model JSON. */
const schemaCheck = compile(buildSchema());
const viaJson = (m: unknown) => JSON.parse(JSON.stringify(m));

const roundTrip = (m: CycleLog) => fromBundle(JSON.parse(stringify(toBundle(m))));
const verified = JSON.parse(await Bun.file(`${import.meta.dir}/codes-verified.json`).text());
const proposed = JSON.parse(await Bun.file(`${import.meta.dir}/CodeSystem-cycle-log.json`).text());
const proposedCodes = new Set<string>(proposed.concept.map((c: any) => c.code));
const key = (c: { system: string; code: string }) => conceptKey(c.system, c.code);
const sct = (code: string): CodeableConcept => ({ coding: [{ system: SYS.sct, code }] });

const ESC_SCT: CodeableConcept[] = [
  { coding: [{ system: SYS.sct, code: "34363003" }] },
  { coding: [{ system: SYS.sct, code: "399939002", display: "Hirsutism" }] },
  { coding: [{ system: SYS.sct, code: "57676002", display: "Joint pain" }], text: "Achy joints" },
  { coding: [{ system: SYS.sct, code: "143661000119109" }] },
];
const RXN = "http://www.nlm.nih.gov/research/umls/rxnorm";

/** A random valid model exercising every field, general escapes, text-only concepts, custom series, displays and texts. */
function randomModel(seed: number, atLimits = false): CycleLog {
  const r = rng(seed);
  const days = atLimits ? r.pick([1, 3, 7]) : r.chance(0.15) ? r.pick([1, 2, 400]) : r.int(1, 400);
  const start = addDays("2000-01-01", r.int(0, 34500)); // leaves room for `days` inside 2000..2099
  const dt = (i: number) => addDays(start, i);
  const m = emptyModel();
  if (atLimits) m.patient = { family: "F" + "é".repeat(62) + "z", given: ["A", "B😀", '"Q\\'], birthDate: "1900-01-01" };
  else if (r.chance(0.3)) m.patient = r.pick([{ family: "Testperson" }, { given: ["Ana", "María"] }, { birthDate: "1990" }, { birthDate: "1990-07" }, { family: "Example", given: ["Sam"], birthDate: "1994-02-09" }]);
  if (atLimits || r.chance(0.25)) {
    const off = r.pick(["-05:00", "+00:00", "Z", "+05:30", "+12:45", "-08:00"]);
    const sec = r.chance(0.3) ? `:${String(r.int(1, 59)).padStart(2, "0")}` : "";
    m.exportedAt = `${dt(days - 1)}T${String(r.int(0, 23)).padStart(2, "0")}:${String(r.int(0, 59)).padStart(2, "0")}${sec}${off}`;
  }
  const longSys = "urn:example:" + "s".repeat(LIMITS.systemMaxChars - 12);
  const weird = 'ü"\\|é 😀'; // non-ASCII, quote, backslash, pipe, space, astral
  const longCode = (i: number) => `${i}-${weird}-`.padEnd(LIMITS.codeMaxChars - 2, "x") + "z" + (i % 10);
  const appMeta = new Map<string, { display?: string; text?: string }>();
  let labelBudget = 0; // tracks displays + coded texts + text-only strings (leaving headroom for ESC_SCT)
  const MAX_GEN_LABELS = LIMITS.maxLabels - 20;
  const appConcept = (i: number): CodeableConcept => {
    const system = atLimits && i % 2 === 0 ? longSys : "https://app.invalid/cs";
    const code = atLimits ? longCode(i) : `c${i}`;
    const k = `${system}|${code}`;
    if (!appMeta.has(k)) {
      const meta: { display?: string; text?: string } = {};
      if ((atLimits || r.chance(0.35)) && labelBudget < MAX_GEN_LABELS) {
        meta.display = atLimits ? [...(`Label ${weird} ` + code)].slice(0, LIMITS.labelMaxChars - 1).join("") + "." : `Label for ${code.slice(-6)}`;
        labelBudget++;
      }
      if ((atLimits ? i % 5 === 0 : r.chance(0.15)) && labelBudget < MAX_GEN_LABELS) {
        meta.text = `Plain ${code.slice(-6)}`;
        labelBudget++;
      }
      appMeta.set(k, meta);
    }
    const meta = appMeta.get(k)!;
    const includeDisp = meta.display != null && (atLimits || r.chance(0.8));
    const includeText = meta.text != null && (atLimits || r.chance(0.8));
    return {
      coding: [includeDisp ? { system, code, display: meta.display } : { system, code }],
      ...(includeText ? { text: meta.text } : {}),
    };
  };
  const textPool = new Set<string>();
  const textConcept = (i: number): CodeableConcept => {
    const t = atLimits ? [...(`Tag ${i} ${weird} ` + "t".repeat(120))].slice(0, LIMITS.labelMaxChars - 1).join("") + "!" : `Free tag ${i % 12}`;
    if (!textPool.has(t)) {
      if (labelBudget >= MAX_GEN_LABELS) return { coding: [{ system: SYS.loinc, code: "LA27913-5" }] };
      textPool.add(t);
      labelBudget++;
    }
    return { text: t };
  };
  const anyConcept = (): CodeableConcept => r.pick([
    ...ESC_SCT,
    { coding: [{ system: RXN, code: "197805", display: "ibuprofen 400 MG Oral Tablet" }] },
    { coding: [{ system: SYS.loinc, code: "LA27913-5" }] },
    textConcept(r.int(0, 11)),
    appConcept(r.int(0, 40)),
  ]);
  const dens = () => (atLimits ? 1 : r.chance(0.3) ? 0 : r.next());
  const d = { b: dens(), p: dens(), s: dens(), t: dens(), x: dens(), med: dens(), w: dens() };
  const unit = r.chance(0.5) ? "Cel" : "[degF]";
  const bbtEntries: TempEntry[] = [];
  const step = r.pick([1, 5, 10]);
  const uniqueConcepts = <T extends string | CodeableConcept>(n: number, gen: () => T): T[] => {
    const seen = new Map<string, T>();
    for (let k = 0; k < n * 2 && seen.size < n; k++) {
      const c = gen();
      const ck = typeof c === "string" ? `kw:${c}` : ccToKey(c);
      if (!seen.has(ck)) seen.set(ck, c);
    }
    return [...seen.values()];
  };
  const bleeding: ObservationEntry<any>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomKind | CodeableConcept>[] = [];
  const mucus: ObservationEntry<any>[] = [];
  const ovulationTest: ObservationEntry<any>[] = [];
  const progesteroneTest: ObservationEntry<any>[] = [];
  const pregnancyTest: ObservationEntry<any>[] = [];
  const sex: ObservationEntry<any>[] = [];
  const mood: ObservationEntry<any>[] = [];
  const energy: ObservationEntry<any>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const pill: ObservationEntry<any>[] = [];
  const medications: MedEntry[] = [];
  for (let i = 0; i < days; i++) {
    const date = dt(i);
    if (r.chance(d.b)) bleeding.push({ date, value: r.chance(0.92) ? r.pick(BLEEDING) : anyConcept() });
    if (r.chance(d.p)) pain.push({ date, value: r.int(0, 10) });
    if (r.chance(d.s)) {
      for (const value of uniqueConcepts(atLimits ? 64 : r.int(1, 5), () => (r.chance(0.7) ? r.pick(SYMPTOM_KIND) : anyConcept())))
        symptoms.push({ date, value });
    }
    if (d.t > 0 && r.chance(d.t)) {
      bbtEntries.push({ date, value: fromHundredths(Math.round((unit === "Cel" ? r.int(3500, 3800) : r.int(9500, 10000)) / step) * step) });
    }
    const coded = <T extends string>(levels: readonly T[]): T | CodeableConcept => (r.chance(0.85) ? r.pick(levels) : anyConcept());
    if (r.chance(d.x)) mucus.push({ date, value: coded(MUCUS) });
    if (r.chance(d.x)) ovulationTest.push({ date, value: coded(OVULATION_TEST) });
    if (r.chance(d.x / 4)) progesteroneTest.push({ date, value: coded(TEST_RESULT) });
    if (r.chance(d.x / 4)) pregnancyTest.push({ date, value: coded(TEST_RESULT) });
    if (r.chance(d.w)) sex.push({ date, value: coded(SEX) });
    if (r.chance(d.w)) mood.push({ date, value: coded(MOOD) });
    if (r.chance(d.w)) energy.push({ date, value: coded(ENERGY) });
    if (r.chance(d.w)) sleep.push({ date, value: r.int(0, 1440) });
    if (r.chance(d.med)) pill.push({ date, value: r.pick(PILL_LOG) });
    if (r.chance(d.med)) {
      for (const code of uniqueConcepts<MedicationKind | CodeableConcept>(atLimits ? 64 : r.int(1, 3), () => (r.chance(0.6) ? r.pick(MEDICATION_KIND) : r.chance(0.5) ? { coding: [{ system: RXN, code: r.pick(["197805", "849574", "313161"]) }] } : anyConcept())))
        medications.push({ date, code, status: r.pick(MED_STATUS) });
    }
  }
  if (bleeding.length) m.bleeding = bleeding;
  if (pain.length) m.pain = pain;
  if (symptoms.length) m.symptoms = symptoms;
  if (bbtEntries.length) m.bbt = { unit, entries: bbtEntries };
  if (mucus.length) m.mucus = mucus;
  if (ovulationTest.length) m.ovulationTest = ovulationTest;
  if (progesteroneTest.length) m.progesteroneTest = progesteroneTest;
  if (pregnancyTest.length) m.pregnancyTest = pregnancyTest;
  if (sex.length) m.sex = sex;
  if (mood.length) m.mood = mood;
  if (energy.length) m.energy = energy;
  if (sleep.length) m.sleep = sleep;
  if (pill.length) m.pill = pill;
  if (medications.length) m.medications = medications;

  const custom: CustomSeries[] = [];
  const nCustom = atLimits ? LIMITS.maxCustomSeries : r.int(0, 6);
  for (let c = 0; c < nCustom; c++) {
    const code: CodeableConcept = r.chance(0.25) && !atLimits
      ? r.pick([{ coding: [{ system: SYS.loinc, code: "41950-7" }] }, { coding: [{ system: SYS.loinc, code: "93831-6" }] }, { coding: [{ system: SYS.sct, code: "25064002" }] }])
      : r.chance(0.2) && !atLimits ? textConcept(100 + c) : appConcept(1000 + c);
    if (custom.some((x) => ccToKey(x.code) === ccToKey(code))) continue;
    const valueType = r.pick(["boolean", "coded", "quantity"] as const);
    const fill = atLimits ? 1 : r.next();
    if (valueType === "boolean") {
      const entries: ObservationEntry<boolean>[] = [];
      for (let i = 0; i < days; i++) if (r.chance(fill)) entries.push({ date: dt(i), value: r.chance(0.5) });
      custom.push({ code, valueType, entries });
    } else if (valueType === "coded") {
      const entries: ObservationEntry<CodeableConcept>[] = [];
      for (let i = 0; i < days; i++) if (r.chance(fill)) {
        for (const value of uniqueConcepts(atLimits ? 64 : r.int(1, 3), anyConcept)) entries.push({ date: dt(i), value });
      }
      custom.push({ code, valueType, entries });
    } else {
      const scale = r.int(0, LIMITS.quantityMaxScale);
      const entries: ObservationEntry<number>[] = [];
      for (let i = 0; i < days; i++) if (r.chance(fill)) {
        entries.push({
          date: dt(i),
          value: atLimits
            ? r.pick([999_999_999.999999, -999_999_999.999999, 0, fromDecimalParts(1, scale), fromDecimalParts(-1, scale)])
            : fromDecimalParts(r.int(-100000, 100000), scale),
        });
      }
      custom.push({ code, valueType, unit: r.pick(["mg", "/min", "{steps}", "Cel", "kg", "10*3/uL"]), entries });
    }
  }
  const intervals: any[] = [];
  for (let k = r.int(0, atLimits ? 20 : 4); k > 0; k--) {
    const a = r.int(0, days - 1), b = r.int(a, days - 1);
    const sa = dt(a), sb = dt(b);
    const iv = r.chance(0.6)
      ? { kind: r.pick(INTERVAL_KIND), start: sa, end: sb }
      : { code: { coding: [{ system: SYS.loinc, code: "8659-5" }] as [{ system: string; code: string }] }, value: r.pick<CodeableConcept>([{ coding: [{ system: SYS.loinc, code: "LA27913-5" }] }, { coding: [{ system: SYS.loinc, code: "LA27905-1" }] }, appConcept(2000 + k)]), start: sa, end: sb };
    const same = (x: any) => ("kind" in x && "kind" in iv ? x.kind === iv.kind : "code" in x && "value" in iv && iv.value ? ccToKey(x.value) === ccToKey(iv.value) : false);
    if (!intervals.some((x) => same(x) && x.start <= sb && sa <= x.end)) intervals.push(iv);
  }
  if (intervals.length) m.intervals = intervals;
  const procedures: any[] = [];
  for (let k = r.int(0, atLimits ? 20 : 3); k > 0; k--) {
    const y = r.int(1950, +start.slice(0, 4) - 1);
    const date = r.chance(0.5) ? dt(r.int(0, days - 1)) : r.pick([`${y}`, `${y}-0${r.int(1, 9)}`, `${y}-1${r.int(0, 2)}-1${r.int(0, 9)}`]);
    const code = r.chance(0.6) ? r.pick(PROCEDURE) : r.pick([{ coding: [{ system: SYS.sct, code: "176837007" }] }, appConcept(3000 + k)]);
    procedures.push({ date, code });
  }
  if (procedures.length) m.procedures = procedures;
  if (atLimits || r.chance(0.3)) m.source = { name: atLimits ? ("App " + weird).padEnd(64, "x") : "App", ...(atLimits || r.chance(0.5) ? { version: atLimits ? "v".repeat(32) : "1.0" } : {}) };
  const conds: (ConditionKind | CodeableConcept)[] = [];
  for (let k = atLimits ? 18 : r.int(0, 4); k > 0; k--) conds.push(r.chance(0.7) ? r.pick(CONDITION_KIND) : r.pick([...ESC_SCT, appConcept(4000 + k)]));
  if (conds.length) m.conditions = conds.map((code) => ({ code, ...(r.chance(0.6) ? { status: r.pick(CONDITION_STATUS) } : {}), ...(r.chance(0.5) ? { onset: r.pick(["1999", "1990-04", "1985-12-31"]) } : {}) }));
  const answers: any[] = [];
  for (let k = atLimits ? 30 : r.int(0, 3); k > 0; k--) {
    const question = r.pick(QUESTION_NAMES), date = dt(r.int(0, days - 1));
    if (atLimits && answers.some((x) => x.question === question && x.date === date)) continue;
    const range = (QUESTIONS[question] as any).range;
    const value = isCodedQuestion(question) ? (r.chance(0.85) ? r.pick(answerNames(question)) : appConcept(6000 + k)) : r.int(range[0], range[1]);
    answers.push({ date, question, value });
  }
  if (answers.length) m.answers = answers;
  if (r.chance(d.b)) {
    const volume: ObservationEntry<number>[] = [];
    for (let i = 0; i < days; i++) if (r.chance(0.3)) volume.push({ date: dt(i), value: r.int(0, 500) });
    if (volume.length) m.volume = volume;
  }
  if (atLimits || r.chance(0.2)) m.reduced = atLimits || r.chance(0.5);
  // a series of readings with components: blood pressure, or an app's own reading with every component valueType
  if (atLimits || r.chance(0.3)) {
    const bp = !atLimits && r.chance(0.5);
    const comps: any[] = bp
      ? [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, valueType: "quantity", unit: "mm[Hg]" }, { code: { coding: [{ system: SYS.loinc, code: "8462-4" }] }, valueType: "quantity", unit: "mm[Hg]" }]
      : Array.from({ length: atLimits ? LIMITS.maxComponents : r.int(1, 4) }, (_, j) => (j % 3 === 0 ? { code: appConcept(7000 + j), valueType: "quantity", unit: "mg" } : j % 3 === 1 ? { code: appConcept(7000 + j), valueType: "boolean" } : { code: appConcept(7000 + j), valueType: "coded" }));
    const value = (k: any) => (k.valueType === "boolean" ? r.chance(0.5) : k.valueType === "coded" ? anyConcept() : bp ? r.int(60, 160) : fromDecimalParts(r.int(-100000, 100000), r.int(0, 2)));
    const fill = atLimits ? 1 : r.next();
    if (custom.length >= LIMITS.maxCustomSeries) custom.pop();
    const entries: any[] = [];
    for (let i = 0; i < days; i++) if (r.chance(fill)) {
      const cvs = comps.filter(() => r.chance(0.85)).map((k) => ({ code: k.code, value: value(k) }));
      if (cvs.length) entries.push({ date: dt(i), components: cvs });
    }
    custom.push({ code: bp ? { coding: [{ system: SYS.loinc, code: "85354-9" }] } : appConcept(7100), valueType: "components", components: comps, entries } as any);
  }
  if (custom.length) m.custom = custom;
  if (r.chance(d.t)) {
    const kind = r.pick(["deviation", "absolute"] as const), unit = r.pick(["Cel", "[degF]"] as const);
    const range = { deviation: { Cel: [-500, 500], "[degF]": [-900, 900] }, absolute: { Cel: [2500, 4000], "[degF]": [7700, 10400] } }[kind][unit];
    const entries: TempEntry[] = [];
    for (let i = 0; i < days; i++) if (r.chance(0.7)) entries.push({ date: dt(i), value: fromHundredths(r.int(range[0], range[1])) });
    if (entries.length) m.skinTemp = { kind, unit, entries };
  }
  addTimes(m, seed, atLimits, start, days);
  if (m.symptoms) m.symptoms.reverse();
  if (m.intervals) m.intervals.reverse();
  if (m.custom) m.custom.reverse();
  return m;
}

/**
 * Times of day and several entries a day for a random model, from their own generator (so the rest of
 * the model does not depend on them): per series none, one time, habitual times (minute or 5-, 15- or
 * 60-minute grid), uniform times or seconds; one or two offsets (a DST change) or arbitrary ones; some
 * days with a repeat of an entry at another time; times on answers and full-date procedures.
 */
function addTimes(m: CycleLog, seed: number, atLimits: boolean, start: string, days: number) {
  const r = rng(seed * 7919 + 17);
  if (!atLimits && r.chance(0.6)) return; // times or repeats on 40% of cards
  const pad = (x: number) => String(x).padStart(2, "0");
  const offs = ["-05:00", "-04:00", "+00:00", "Z", "+05:30", "+05:45", "+14:00", "-12:00", "-09:30", "+12:45"];
  const offMode = atLimits ? 2 : r.int(0, 2), o1 = r.pick(offs), o2 = r.pick(offs), cut = addDays(start, r.int(0, days));
  const off = (date: string) => (offMode === 0 ? o1 : offMode === 1 ? (date < cut ? o1 : o2) : r.pick(offs));
  const tod = (min: number, sec: number, date: string) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}${sec || r.chance(0.05) ? ":" + pad(sec) : ""}${off(date)}`;
  for (const sr of perDaySeries(m)) {
    if (!sr.entries.length || (!atLimits && r.chance(0.5))) continue;
    const mode = atLimits ? r.int(2, 4) : r.pick([0, 0, 1, 1, 1, 2, 3, 4]), mean = r.int(0, 1439), grid = r.pick([1, 1, 5, 15, 60]);
    const fill = mode >= 2 ? r.pick([0.05, 0.2]) : r.pick([1, 1, 0.5, 0.1]);
    const repeat = atLimits ? 0.5 : r.pick([0, 0, 0.05, 0.3]);
    const time = (date: string) => {
      const min = mode === 0 ? mean : mode === 1 || mode === 4 ? Math.min(1439, Math.max(0, Math.round((mean + (r.next() - 0.5) * 120) / grid) * grid)) : r.int(0, 1439);
      return tod(min, mode === 4 || (atLimits && r.chance(0.5)) ? r.int(0, 59) : 0, date);
    };
    const origLen = sr.entries.length;
    const extras: any[] = [];
    for (let idx = 0; idx < origLen; idx++) {
      if (atLimits && idx > 0) break;
      const e = sr.entries[idx];
      const cal = datePart(e.date);
      if (atLimits ? idx === 0 : r.chance(fill)) e.date = `${cal}T${time(cal)}`;
      if (r.chance(repeat)) {
        const k = r.int(0, 3);
        const src = k === 3 ? r.pick(sr.entries) : e;
        const copy = structuredClone(src);
        copy.date = k === 0 ? `${cal}T${time(cal)}` : k === 1 ? e.date : k === 2 ? cal : r.chance(0.5) ? e.date : cal;
        extras.push(copy);
      }
    }
    sr.entries.push(...extras);
  }
  for (const a of m.answers ?? []) if (atLimits || r.chance(0.5)) a.date = `${datePart(a.date)}T${tod(r.int(0, 1439), r.chance(0.2) ? r.int(1, 59) : 0, datePart(a.date))}`;
  for (const p of m.procedures ?? []) if (p.date.length === 10 && (atLimits || r.chance(0.5))) p.date = `${p.date}T${tod(r.int(0, 1439), 0, p.date)}`;
}

/**
 * Invalid cases of the rejection table below that a JSON Schema cannot reject, each with the cross-field
 * rule it breaks (CROSS_FIELD_RULES in make-schema.ts, MODEL.md §6). Every other case must be rejected by the schema.
 */
const CROSS_FIELD_CASES: Record<string, string> = {
  "bad calendar date": "calendar-date",
  "bad SCTID check digit": "snomed-check-digit",
  "description id, not a concept": "snomed-check-digit",
  "dates span > max": "date-span",
  "interval start after end": "date-span",
  "bbt too many decimals": "decimal-precision",
  "custom quantity too many decimals": "decimal-precision",
  "med dose too many decimals": "decimal-precision",
  "two custom series, same code": "unique-custom-code",
  "heart rate in a unit its R4 profile does not allow": "vital-sign-profile",
  "blood pressure in the wrong unit": "vital-sign-profile",
  "component entry with undeclared component": "component-reading",
  "two components with one code": "component-reading",
  "component value of the wrong valueType": "component-reading",
  "duplicate component in one entry": "component-reading",
  "a reading entry with no component": "component-reading",
  "birth date not a date": "calendar-date",
  "exportedAt not a real calendar date": "calendar-date",
  "one component code with two units on the card": "component-reading",
  "excludeReason without excluded": "entries",
  "text on built-in concept": "display-consistency",
  "conflicting displays for one concept": "display-consistency",
  "conflicting texts for one concept": "display-consistency",
};
/** More cases for the schema / cross-field split: [name, mutate(base), rule id or "schema"]. */
const SCHEMA_PROBES: [string, (m: any) => void, string][] = [
  ["onset before 1900", (m) => { m.conditions = [{ code: "uterine-fibroids", onset: "1899" }]; }, "schema"],
  ["onset after 2150", (m) => { m.conditions = [{ code: "uterine-fibroids", onset: "2151" }]; }, "schema"],
  ["date before 2000", (m) => { m.bleeding = [{ date: "1999-12-31", value: "light" }]; }, "schema"],
  ["date not a date at all", (m) => { m.bleeding = [{ date: "2026-1-1", value: "light" }]; }, "schema"],
  ["null entry in bleeding array", (m) => { m.bleeding = [null]; }, "schema"],
  ["unknown top-level field", (m) => { m.note = "hi"; }, "schema"],
  ["legacy labels field", (m) => { m.labels = { "urn:x|a": "A" }; }, "schema"],
  ["legacy start field", (m) => { m.start = "2026-01-01"; }, "schema"],
  ["legacy days field", (m) => { m.days = 10; }, "schema"],
  ["unknown field in skinTemp", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", entries: [{ date: "2026-01-01", value: 0.1 }], baseline: 34 }; }, "schema"],
  ["both interval forms", (m) => { m.intervals = [{ kind: "patch", code: { coding: [{ system: "urn:x", code: "y" }] }, value: { coding: [{ system: "urn:x", code: "z" }] }, start: "2026-01-01", end: "2026-01-02" }]; }, "schema"],
  ["legacy lactating interval kind", (m) => { m.intervals = [{ kind: "lactating", start: "2026-01-01", end: "2026-01-02" }]; }, "schema"],
  ["procedure with day instead of date", (m) => { m.procedures = [{ code: "iud-insertion", day: 3 }]; }, "schema"],
  ["procedure time on partial date", (m) => { m.procedures = [{ date: "2019-05T07:00+00:00", code: "hysterectomy" }]; }, "schema"],
  ["bbt with its own time", (m) => { m.bbt = { unit: "Cel", time: "06:00", entries: [{ date: "2026-01-01", value: 36.5 }] }; }, "schema"],
  ["Fahrenheit reading in a Celsius series", (m) => { m.bbt = { unit: "Cel", entries: [{ date: "2026-01-01", value: 98 }] }; }, "schema"],
  ["exportedAt with -00:00", (m) => { m.exportedAt = "2026-01-01T12:00-00:00"; }, "schema"],
  ["time 24:00", (m) => { m.pain = [{ date: "2026-01-02T24:00+00:00", value: 3 }]; }, "schema"],
  ["seconds 60", (m) => { m.pain = [{ date: "2026-01-02T07:00:60+00:00", value: 3 }]; }, "schema"],
  ["an entry without a value", (m) => { m.pain = [{ date: "2026-01-02T07:00+00:00" }]; }, "schema"],
  ["an entry with another field", (m) => { m.pain = [{ date: "2026-01-02", value: 3, note: "x" }]; }, "schema"],
  ["an entry's value out of range", (m) => { m.pain = [{ date: "2026-01-02T07:00+00:00", value: 11 }]; }, "schema"],
  ["absolute skin temperature as a deviation", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", entries: [{ date: "2026-01-01", value: 33 }] }; }, "schema"],
  ["numeric answer to a coded question", (m) => { m.answers = [{ date: "2026-01-01", question: "usual-cycle-length", value: 28 }]; }, "schema"],
  ["coded answer to a numeric question", (m) => { m.answers = [{ date: "2026-01-01", question: "age-at-menarche", value: "12" }]; }, "schema"],
  ["custom series with a reserved SNOMED code", (m) => { m.custom = [{ code: { coding: [{ system: SYS.sct, code: "364316005" }] }, valueType: "boolean", entries: [{ date: "2026-01-01", value: true }] }]; }, "schema"],
  ["custom series with legacy shape field", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, shape: "boolean", entries: [{ date: "2026-01-01", value: true }] }]; }, "schema"],
  ["display with trailing space", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:x", code: "a", display: "A " }] } }]; }, "schema"],
  ["text with trailing space", (m) => { m.symptoms = [{ date: "2026-01-01", value: { text: "Brain fog " } }]; }, "schema"],
  ["system longer than 255", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:" + "s".repeat(252), code: "a" }] } }]; }, "schema"],
  ["system containing pipe", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:x|y", code: "a" }] } }]; }, "schema"],
  ["numeric SNOMED string in symptoms", (m) => { m.symptoms = [{ date: "2026-01-01", value: "25064002" }]; }, "schema"],
  ["more than 20,000 facts", (m) => {
    const entries: any[] = [];
    for (let d = 0; d < 400; d++) {
      const date = addDays("2026-01-01", d);
      for (let i = 0; i < 64; i++) entries.push({ date, value: { coding: [{ system: "urn:x", code: `s${i}` }] } });
    }
    m.symptoms = entries;
  }, "fact-limit"],
  ["unpaired surrogate in a display", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:x", code: "a", display: "A\ud800" }] } }]; }, "no-unpaired-surrogates"],
  ["SNOMED Coding with a non-id code", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "abc" }] } }]; }, "snomed-check-digit"],
  ["leap day in a common year", (m) => { m.procedures = [{ date: "2019-02-29", code: "hysterectomy" }]; }, "calendar-date"],
];

describe("model validation", () => {
  test("all samples are valid", () => {
    for (const s of SAMPLES) expect(errors(s.model)).toEqual([]);
  });
  const base = () => { const m = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "light" }]; return m; };
  const bad: [string, (m: any) => void, string, RegExp][] = [
    ["bad calendar date", (m) => { m.bleeding = [{ date: "2026-02-30", value: "light" }]; }, "bleeding[0].date", /calendar date/],
    ["dates span > max", (m) => { m.bleeding.push({ date: "2055-01-01", value: "light" }); }, "", /span.*limit 10000/],
    ["bleeding value", (m) => { m.bleeding = [{ date: "2026-01-01", value: "gushing" }]; }, "bleeding[0].value", /2026-01-01/],
    ["pain 11", (m) => { m.pain = [{ date: "2026-01-02", value: 11 }]; }, "pain[0].value", /0\.\.10.*custom quantity/],
    ["pain 2.5", (m) => { m.pain = [{ date: "2026-01-02", value: 2.5 }]; }, "pain[0].value", /integer/],
    ["bad SCTID check digit", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: SYS.sct, code: "431416002" }] } }]; }, "symptoms[0].value.coding[0].code", /Verhoeff.*2026-01-03/],
    ["description id, not a concept", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: SYS.sct, code: "2154741012" }] } }]; }, "symptoms[0].value.coding[0].code", /partition/],
    ["unknown string symptom", (m) => { m.symptoms = [{ date: "2026-01-03", value: "brain-fog" }]; }, "symptoms[0].value", /SymptomKind/],
    ["empty CodeableConcept", (m) => { m.symptoms = [{ date: "2026-01-03", value: {} }]; }, "symptoms[0].value", /coding and\/or text/],
    ["CodeableConcept with empty coding array", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [] } }]; }, "symptoms[0].value.coding", /1-element/],
    ["CodeableConcept with two codings", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: "urn:x", code: "a" }, { system: "urn:x", code: "b" }] } }]; }, "symptoms[0].value.coding", /1-element/],
    ["legacy bare Coding in symptoms", (m) => { m.symptoms = [{ date: "2026-01-03", value: { system: "urn:x", code: "a" } }]; }, "symptoms[0].value.system", /unknown field/],
    ["text on built-in concept", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: SYS.sct, code: "25064002" }], text: "My headache" } }]; }, "symptoms[0].value.text", /not allowed on built-in/],
    ["relative system", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: "codes", code: "x" }] } }]; }, "symptoms[0].value.coding[0].system", /absolute URI/],
    ["code too long", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: "urn:x", code: "a".repeat(LIMITS.codeMaxChars + 1) }] } }]; }, "symptoms[0].value.coding[0].code", /limit 128/],
    ["code with control char", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: "urn:x", code: "a\nb" }] } }]; }, "symptoms[0].value.coding[0].code", /control/],
    ["code with double space", (m) => { m.symptoms = [{ date: "2026-01-03", value: { coding: [{ system: "urn:x", code: "a  b" }] } }]; }, "symptoms[0].value.coding[0].code", /whitespace/],
    ["bbt out of range", (m) => { m.bbt = { unit: "Cel", entries: [{ date: "2026-01-01", value: 45 }] }; }, "bbt.entries[0].value", /34\.\.42/],
    ["bbt too many decimals", (m) => { m.bbt = { unit: "Cel", entries: [{ date: "2026-01-01", value: 36.523 }] }; }, "bbt.entries[0].value", /2 decimal/],
    ["bbt with a time field", (m) => { m.bbt = { unit: "Cel", time: "06:30", entries: [{ date: "2026-01-01", value: 36.5 }] }; }, "bbt.time", /unknown field/],
    ["excludeReason without excluded", (m) => { m.bbt = { unit: "Cel", entries: [{ date: "2026-01-01", value: 36.5, excludeReason: "fever" }] }; }, "bbt.entries[0].excludeReason", /excluded: true/],
    ["exportedAt not a real calendar date", (m) => { m.exportedAt = "2026-02-30T12:00+00:00"; }, "exportedAt", /calendar date/],
    ["exportedAt with -00:00", (m) => { m.exportedAt = "2026-01-01T12:00-00:00"; }, "exportedAt", /not -00:00/],
    ["time without an offset", (m) => { m.pain = [{ date: "2026-01-02T07:00", value: 3 }]; }, "pain[0].date", /UTC offset/],
    ["time with offset -00:00", (m) => { m.pain = [{ date: "2026-01-02T07:00-00:00", value: 3 }]; }, "pain[0].date", /not -00:00/],
    ["time offset not on a quarter hour", (m) => { m.pain = [{ date: "2026-01-02T07:00+05:20", value: 3 }]; }, "pain[0].date", /00\/15\/30\/45/],
    ["an entry's value out of range", (m) => { m.pain = [{ date: "2026-01-02T07:00+00:00", value: 11 }]; }, "pain[0].value", /0\.\.10/],
    ["an entry without a value", (m) => { m.pain = [{ date: "2026-01-02T07:00+00:00" }]; }, "pain[0].value", /required/],
    ["an entry with another field", (m) => { m.pain = [{ date: "2026-01-02", value: 3, note: "x" }]; }, "pain[0].note", /unknown field/],
    ["one component code with two units on the card", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "mg" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: 1 }] }] }, { code: { coding: [{ system: "urn:x", code: "s" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "g" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: 1 }] }] }]; }, "custom[1].components[0]", /one valueType and unit/],
    ["a reading entry with no component", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }], entries: [{ date: "2026-01-01T07:00+00:00", components: [] }] }]; }, "custom[0].entries[0].components", /1\.\.16/],
    ["procedure time on partial date", (m) => { m.procedures = [{ date: "2019-05T07:00+00:00", code: "hysterectomy" }]; }, "procedures[0].date", /full YYYY-MM-DD/],
    ["answer date malformed", (m) => { m.answers = [{ date: "2026-01-01T7:00+00:00", question: "periods-per-year", value: 12 }]; }, "answers[0].date", /not a time/],
    ["sleep > 24 h", (m) => { m.sleep = [{ date: "2026-01-04", value: 1441 }]; }, "sleep[0].value", /0\.\.1440/],
    ["mood not a level or CodeableConcept", (m) => { m.mood = [{ date: "2026-01-04", value: "great" }]; }, "mood[0].value", /not a level/],
    ["pill value", (m) => { m.pill = [{ date: "2026-01-04", value: "late" }]; }, "pill[0].value", /taken, missed/],
    ["med status", (m) => { m.medications = [{ date: "2026-01-04", code: "ibuprofen", status: "maybe" }]; }, "medications[0].status", /status/],
    ["med dose non-positive", (m) => { m.medications = [{ date: "2026-01-04", code: "ibuprofen", status: "taken", dose: { value: 0, unit: "mg" } }]; }, "medications[0].dose.value", /positive decimal/],
    ["med dose too many decimals", (m) => { m.medications = [{ date: "2026-01-04", code: "ibuprofen", status: "taken", dose: { value: 1.1234567, unit: "mg" } }]; }, "medications[0].dose.value", /6 decimal/],
    ["med dose legacy scale field", (m) => { m.medications = [{ date: "2026-01-04", code: "ibuprofen", status: "taken", dose: { value: 400, scale: 0, unit: "mg" } }]; }, "medications[0].dose.scale", /unknown field/],
    ["interval start after end", (m) => { m.intervals = [{ kind: "pregnant", start: "2026-01-10", end: "2026-01-05" }]; }, "intervals[0]", /after end/],
    ["interval with a per-day built-in code", (m) => { m.intervals = [{ code: { coding: [{ system: SYS.loinc, code: "72514-3" }] }, value: { coding: [{ system: "urn:x", code: "y" }] }, start: "2026-01-01", end: "2026-01-02" }]; }, "intervals[0].code", /per-day series code/],
    ["procedure date not a date", (m) => { m.procedures = [{ date: "2021-13", code: "hysterectomy" }]; }, "procedures[0].date", /FHIR date/],
    ["volume over 500 mL", (m) => { m.volume = [{ date: "2026-01-01", value: 501 }]; }, "volume[0].value", /0\.\.500/],
    ["skin temperature outside range", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", entries: [{ date: "2026-01-01", value: 6 }] }; }, "skinTemp.entries[0].value", /-5\.\.5/],
    ["skin temperature kind", (m) => { m.skinTemp = { kind: "relative", unit: "Cel", entries: [{ date: "2026-01-01", value: 0.1 }] }; }, "skinTemp.kind", /deviation or absolute/],
    ["condition status", (m) => { m.conditions = [{ code: "uterine-fibroids", status: "confirmed" }]; }, "conditions[0].status", /active, recurrence, relapse, inactive, remission, resolved/],
    ["answer value out of range", (m) => { m.answers = [{ date: "2026-01-01", question: "missed-periods-3-months", value: 4 }]; }, "answers[0].value", /0\.\.3/],
    ["answer to an unknown question", (m) => { m.answers = [{ date: "2026-01-01", question: "favourite-colour", value: 1 }]; }, "answers[0].question", /not one of/],
    ["coded answer not an answer", (m) => { m.answers = [{ date: "2026-01-01", question: "period-in-last-year", value: "maybe" }]; }, "answers[0].value", /neither an answer/],
    ["source name too long", (m) => { m.source = { name: "x".repeat(65) }; }, "source.name", /limit 64/],
    ["custom uses a built-in code", (m) => { m.custom = [{ code: { coding: [{ system: SYS.loinc, code: "72514-3" }] }, valueType: "quantity", unit: "{score}", entries: [{ date: "2026-01-01", value: 3 }] }]; }, "custom[0].code", /built-in series/],
    ["heart rate in a unit its R4 profile does not allow", (m) => { m.custom = [{ code: { coding: [{ system: SYS.loinc, code: "8867-4" }] }, valueType: "quantity", unit: "{beats}/min", entries: [{ date: "2026-01-01", value: 60 }] }]; }, "custom[0].unit", /heartrate profile/],
    ["blood pressure in the wrong unit", (m) => { m.custom = [{ code: { coding: [{ system: SYS.loinc, code: "85354-9" }] }, valueType: "components", components: [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, valueType: "quantity", unit: "kPa" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, value: 16 }] }] }]; }, "custom[0].components[0].unit", /mm\[Hg\]/],
    ["component entry with undeclared component", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: "urn:x", code: "b" }] }, value: true }] }] }]; }, "custom[0].entries[0].components[0].code", /not a declared component/],
    ["duplicate component in one entry", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: true }, { code: { coding: [{ system: "urn:x", code: "a" }] }, value: false }] }] }]; }, "custom[0].entries[0].components[1].code", /duplicate component/],
    ["two components with one code", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }, { code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "coded" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: true }] }] }]; }, "custom[0].components[1].code", /already uses/],
    ["component value of the wrong valueType", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }], entries: [{ date: "2026-01-01", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: 1 }] }] }]; }, "custom[0].entries[0].components[0].value", /true or false/],
    ["reduced not a boolean", (m) => { m.reduced = "yes"; }, "reduced", /true or false/],
    ["two custom series, same code", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean", entries: [{ date: "2026-01-01", value: true }] }, { code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean", entries: [{ date: "2026-01-01", value: false }] }]; }, "custom[1].code", /one series per code/],
    ["custom valueType", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "text", entries: [{ date: "2026-01-01", value: "hi" }] }]; }, "custom[0].valueType", /boolean, coded, quantity or components/],
    ["quantity too big", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "mg", entries: [{ date: "2026-01-01", value: 10 ** 9 }] }]; }, "custom[0].entries[0].value", /1,000,000,000/],
    ["custom quantity too many decimals", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "mg", entries: [{ date: "2026-01-01", value: 1.1234567 }] }]; }, "custom[0].entries[0].value", /6 decimal/],
    ["custom quantity legacy scale field", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "mg", scale: 0, entries: [{ date: "2026-01-01", value: 1 }] }]; }, "custom[0].scale", /unknown field/],
    ["unit with space", (m) => { m.custom = [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "m g", entries: [{ date: "2026-01-01", value: 1 }] }]; }, "custom[0].unit", /UCUM/],
    ["too many custom series", (m) => { m.custom = Array.from({ length: 33 }, (_, i) => ({ code: { coding: [{ system: "urn:x", code: `s${i}` }] }, valueType: "boolean", entries: [{ date: "2026-01-01", value: true }] })); }, "custom", /limit 32/],
    ["conflicting displays for one concept", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:x", code: "a", display: "Alpha" }] } }, { date: "2026-01-02", value: { coding: [{ system: "urn:x", code: "a", display: "Beta" }] } }]; }, "symptoms[1].value.coding[0].display", /conflicts/],
    ["conflicting texts for one concept", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:x", code: "a" }], text: "One" } }, { date: "2026-01-02", value: { coding: [{ system: "urn:x", code: "a" }], text: "Two" } }]; }, "symptoms[1].value.text", /conflicts/],
    ["display too long", (m) => { m.symptoms = [{ date: "2026-01-01", value: { coding: [{ system: "urn:x", code: "a", display: "x".repeat(LIMITS.labelMaxChars + 1) }] } }]; }, "symptoms[0].value.coding[0].display", /limit 128/],
    ["patient extra field", (m) => { m.patient = { family: "X", mrn: "123" }; }, "patient.mrn", /not carried/],
    ["patient name too long", (m) => { m.patient = { family: "x".repeat(65) }; }, "patient.family", /limit 64/],
    ["too many given names", (m) => { m.patient = { given: ["a", "b", "c", "d"] }; }, "patient.given", /limit 3/],
    ["birth date not a date", (m) => { m.patient = { birthDate: "1990-02-30" }; }, "patient.birthDate", /FHIR date/],
  ];
  for (const [name, mutate, path, msg] of bad) {
    test(`rejects ${name} with a precise message`, () => {
      const m = base(); mutate(m);
      const p = errors(m).find((e) => e.path === path);
      expect(p?.message ?? `no error at ${path}: ${JSON.stringify(errors(m))}`).toMatch(msg);
    });
  }
  test("the JSON Schema rejects every shape violation; every other invalid case breaks a named cross-field rule", () => {
    const ruleIds = CROSS_FIELD_RULES.map((r) => r.id);
    for (const name of Object.keys(CROSS_FIELD_CASES)) expect(bad.map((b) => b[0])).toContain(name);
    const cases: [string, (m: any) => void, string][] = [...bad.map(([name, mutate]) => [name, mutate, CROSS_FIELD_CASES[name] ?? "schema"] as [string, (m: any) => void, string]), ...SCHEMA_PROBES];
    for (const [name, mutate, rule] of cases) {
      const m = base(); mutate(m);
      expect({ name, validateRejects: errors(m).length > 0 }).toEqual({ name, validateRejects: true });
      const problems = schemaCheck(viaJson(m));
      if (rule === "schema") expect({ name, schemaRejects: problems.length > 0 }).toEqual({ name, schemaRejects: true });
      else {
        expect(ruleIds).toContain(rule);
        expect({ name, schemaProblems: problems }).toEqual({ name, schemaProblems: [] });
      }
    }
    // every cross-field rule is exercised (number spelling needs JSON text: see the validateJson test)
    const exercised = new Set(cases.map((c) => c[2]));
    expect(ruleIds.filter((r) => !exercised.has(r) && r !== "number-spelling")).toEqual([]);
    for (const text of [
      '{"pain":[{"date":"2026-01-01","value":-0}]}',
      '{"pain":[{"date":"2026-01-01","value":2.0}]}',
      '{"bbt":{"unit":"Cel","entries":[{"date":"2026-01-01","value":36.500}]}}',
    ]) {
      expect(validateJson(text).length).toBeGreaterThan(0);
      expect(schemaCheck(JSON.parse(text))).toEqual([]);
    }
  });
  test("an empty model {} and emptyModel() are valid, canonical {}, without warnings", () => {
    expect(emptyModel()).toEqual({});
    expect(validate({})).toEqual([]);
    expect(validate(emptyModel())).toEqual([]);
    expect(datedSpan({})).toBeNull();
    expect(toBundle({}).entry).toEqual([{ fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } }]);
    expect(roundTrip({})).toEqual({});
    // Optional null/empty/false fields are accepted on input and omitted by normalize()
    const messy: any = { patient: {}, reduced: false, bleeding: [], pain: null, intervals: [], bbt: { unit: "Cel", entries: [] }, custom: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean", entries: [] }] };
    expect(errors(messy)).toEqual([]);
    expect(normalize(messy)).toEqual({});
  });
  test("SNOMED id check accepts every SNOMED code in the tables and the evidence file", () => {
    const ids = [...BUILTIN_SYMPTOMS, ...BUILTIN_MEDICATIONS].map((e) => e.id).filter((id) => /^\d+$/.test(id));
    for (const r of verified.rows) if (r.system === SYS.sct) ids.push(r.code);
    for (const id of ids) expect(isConceptId(id)).toBe(true);
  });
  test("intervals of one state that overlap or touch are merged by normalize", () => {
    const m = emptyModel(); m.bleeding = [{ date: "2026-01-01", value: "light" }];
    m.intervals = [
      { kind: "ring", start: "2026-01-01", end: "2026-01-06" },
      { code: { coding: [{ system: SYS.loinc, code: "8659-5" }] }, value: { coding: [{ system: SYS.loinc, code: "LA27911-9" }] }, start: "2026-01-06", end: "2026-01-09" },
      { kind: "ring", start: "2026-01-10", end: "2026-01-11" },
      { kind: "patch", start: "2026-01-03", end: "2026-01-04" },
      { kind: "ring", start: "2026-01-16", end: "2026-01-17" },
    ];
    expect(errors(m)).toEqual([]);
    expect(normalize(m).intervals).toEqual([
      { kind: "ring", start: "2026-01-01", end: "2026-01-11" },
      { kind: "patch", start: "2026-01-03", end: "2026-01-04" },
      { kind: "ring", start: "2026-01-16", end: "2026-01-17" },
    ]);
    expect(roundTrip(m)).toEqual(normalize(m));
  });
  test("normalize folds built-in CodeableConcepts, preserves escape displays and texts, supports text-only concepts, and normalizes Z/:00", () => {
    const m: CycleLog = {
      exportedAt: "2026-01-05T14:30:00Z",
      mood: [{ date: "2026-01-01T08:00:00Z", value: { coding: [{ system: SYS.proposed, code: "valence-neutral", display: "Neutral" }] } }],
      pregnancyTest: [{ date: "2026-01-02", value: { coding: [{ system: SYS.sct, code: "260385009", display: "Negative" }] } }],
      symptoms: [
        { date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "25064002", display: "Headache" }] } },
        { date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "422400008", display: "Vomiting" }], text: "Threw up" } },
        { date: "2026-01-02", value: { coding: [{ system: SYS.sct, code: "422400008" }] } },
        { date: "2026-01-01", value: { coding: [{ system: "https://app.invalid/cs", code: "fog", display: "Brain fog" }] } },
        { date: "2026-01-02", value: { coding: [{ system: "https://app.invalid/cs", code: "fog" }] } },
        { date: "2026-01-02", value: { text: "Puffy eyes" } },
      ],
      medications: [
        { date: "2026-01-01", code: { coding: [{ system: SYS.sct, code: "38268001", display: "Ibuprofen" }] }, status: "taken" },
        { date: "2026-01-01", code: { coding: [{ system: RXN, code: "314076", display: "lisinopril 10 MG Oral Tablet" }] }, status: "taken" },
        { date: "2026-01-02", code: { coding: [{ system: RXN, code: "314076" }] }, status: "taken" },
      ],
      conditions: [
        { code: { coding: [{ system: SYS.sct, code: "237055002", display: "Polycystic ovary syndrome" }] }, status: "active" },
        { code: { text: "Recurring seasonal allergies" }, status: "active" },
      ],
      bbt: { unit: "Cel", entries: [{ date: "2026-01-01T06:30:00-05:00", value: 36.5, excluded: true, excludeReason: { coding: [{ system: SYS.proposed, code: "exclude-fever" }] } }] },
      intervals: [
        { code: { coding: [{ system: SYS.loinc, code: "8659-5" }] }, value: { coding: [{ system: SYS.loinc, code: "LA27903-6" }] }, start: "2026-01-01", end: "2026-01-03" },
        { code: { coding: [{ system: SYS.loinc, code: "63895-7" }] }, value: { coding: [{ system: SYS.loinc, code: "LA29252-6" }] }, start: "2026-01-01", end: "2026-01-03" },
      ],
      procedures: [{ date: "2026-01-02T10:00:00Z", code: { coding: [{ system: SYS.sct, code: "65200003", display: "IUD insertion" }] } }],
      answers: [{ date: "2026-01-02", question: "period-in-last-year", value: { coding: [{ system: SYS.loinc, code: "LA33-6", display: "Yes" }] } }],
    };
    expect(errors(m)).toEqual([]);
    const n = normalize(m);
    expect(n.exportedAt).toBe("2026-01-05T14:30+00:00");
    expect(toBundle(m).timestamp).toBe("2026-01-05T14:30:00+00:00");
    expect(n.mood).toEqual([{ date: "2026-01-01T08:00+00:00", value: "neutral" }]);
    expect(n.pregnancyTest).toEqual([{ date: "2026-01-02", value: "negative" }]);
    expect(n.symptoms).toEqual([
      { date: "2026-01-01", value: "headache" },
      { date: "2026-01-01", value: { coding: [{ system: SYS.sct, code: "422400008", display: "Vomiting" }], text: "Threw up" } },
      { date: "2026-01-01", value: { coding: [{ system: "https://app.invalid/cs", code: "fog", display: "Brain fog" }] } },
      { date: "2026-01-02", value: { coding: [{ system: SYS.sct, code: "422400008", display: "Vomiting" }], text: "Threw up" } },
      { date: "2026-01-02", value: { coding: [{ system: "https://app.invalid/cs", code: "fog", display: "Brain fog" }] } },
      { date: "2026-01-02", value: { text: "Puffy eyes" } },
    ]);
    expect(n.medications).toEqual([
      { date: "2026-01-01", code: "ibuprofen", status: "taken" },
      { date: "2026-01-01", code: { coding: [{ system: RXN, code: "314076", display: "lisinopril 10 MG Oral Tablet" }] }, status: "taken" },
      { date: "2026-01-02", code: { coding: [{ system: RXN, code: "314076", display: "lisinopril 10 MG Oral Tablet" }] }, status: "taken" },
    ]);
    expect(n.conditions).toEqual([
      { code: "pcos", status: "active" },
      { code: { text: "Recurring seasonal allergies" }, status: "active" },
    ]);
    expect(n.bbt!.entries[0]).toEqual({ date: "2026-01-01T06:30-05:00", value: 36.5, excluded: true, excludeReason: "fever" });
    expect(n.intervals).toEqual([
      { kind: "copper-iud", start: "2026-01-01", end: "2026-01-03" },
      { kind: "breastfeeding", start: "2026-01-01", end: "2026-01-03" },
    ]);
    expect(n.procedures).toEqual([{ date: "2026-01-02T10:00+00:00", code: "iud-insertion" }]);
    expect(n.answers).toEqual([{ date: "2026-01-02", question: "period-in-last-year", value: "yes" }]);
    expect(roundTrip(m)).toEqual(n);
  });
});

describe("validate is total and agrees with normalize and toBundle", () => {
  // 1. concepts with fixed displays (built-in Observation codes) used as values elsewhere
  test("built-in fact-type codes used as escape values or custom codes round-trip (and strip display)", () => {
    const m: CycleLog = {
      bleeding: [{ date: "2026-01-01", value: "light" }],
      symptoms: [
        { date: "2026-01-02", value: { coding: [{ system: SYS.loinc, code: "8310-5" }] } },
        { date: "2026-01-02", value: { coding: [{ system: SYS.proposed, code: "menstrual-bleeding" }] } },
        { date: "2026-01-02", value: { coding: [{ system: SYS.obsCat, code: "vital-signs", display: "Vital Signs" }] } },
        { date: "2026-01-02", value: { coding: [{ system: SYS.loinc, code: "72514-3" }] } },
      ],
      mood: [{ date: "2026-01-02", value: { coding: [{ system: SYS.proposed, code: "symptom" }] } }],
      medications: [{ date: "2026-01-03", code: { coding: [{ system: SYS.loinc, code: "8310-5" }] }, status: "taken" }],
      procedures: [{ date: "2026-01-03", code: { coding: [{ system: SYS.proposed, code: "menstrual-flow" }] } }],
      custom: [{ code: { coding: [{ system: SYS.obsCat, code: "vital-signs" }] }, valueType: "boolean", entries: [{ date: "2026-01-01", value: true }, { date: "2026-01-03", value: false }] }],
    };
    expect(errors(m)).toEqual([]);
    const n = normalize(m);
    const vsSym = n.symptoms!.find((s) => typeof s.value !== "string" && "coding" in s.value && s.value.coding[0].code === "vital-signs")!.value as { coding: [{ display?: string }] };
    expect(vsSym.coding[0].display).toBeUndefined();
    expect(roundTrip(m)).toEqual(n);
  });
  // 2. never throw
  test("non-object entries are problems, not exceptions", () => {
    const cases: any[] = [5, null, [], "x", { bleeding: 5 },
      { intervals: [5, null, "x", []] }, { procedures: [5, null] },
      { custom: [5, null, { valueType: "coded", entries: 5 }] }, { bbt: 5 },
      { medications: [5, null, "x"] }, { patient: 5 }];
    for (const c of cases) {
      const p = validate(c);
      expect(p.some((x) => x.level === "error")).toBe(true);
      expect(p.some((x) => x.message.startsWith("internal:"))).toBe(false);
    }
  });
  test("fuzz: 3,000 mutated and random models never make validate throw", () => {
    const r = rng(4242);
    const junk = (depth: number): any => {
      const k = r.int(0, depth > 2 ? 5 : 8);
      const alts: (() => any)[] = [() => null, () => true, () => r.int(-5, 500), () => "x", () => "2026-01-01", () => r.pick(["light", "headache", "negative", "taken"]),
        () => Array.from({ length: r.int(0, 3) }, () => junk(depth + 1)),
        () => Object.fromEntries(Array.from({ length: r.int(0, 3) }, () => [r.pick(["kind", "code", "coding", "text", "system", "display", "start", "end", "day", "date", "valueType", "shape", "entries", "components", "unit", "scale", "status", "question", "value", "onset", "name", "version", "x"]), junk(depth + 1)])),
        () => Object.fromEntries([["exportedAt", junk(depth + 1)], ["bleeding", junk(depth + 1)]])];
      return alts[k]();
    };
    const paths = (o: any, pre: string[] = [], acc: string[][] = []): string[][] => {
      if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { acc.push([...pre, k]); if (acc.length < 400) paths(v, [...pre, k], acc); }
      return acc;
    };
    for (let i = 0; i < 3000; i++) {
      let m: any;
      if (i % 3 === 0) m = junk(0);
      else {
        m = JSON.parse(JSON.stringify(randomModel(i % 50 + 1)));
        const ps = paths(m);
        for (let k = r.int(1, 3); k > 0 && ps.length; k--) {
          const path = r.pick(ps); let o = m;
          for (const seg of path.slice(0, -1)) o = o?.[seg];
          if (o && typeof o === "object") o[path.at(-1)!] = junk(1);
        }
      }
      const p = validate(m);
      expect(Array.isArray(p)).toBe(true);
      const internal = p.find((x) => x.message.startsWith("internal:"));
      if (internal) throw new Error(`validate threw on ${JSON.stringify(m).slice(0, 300)}: ${internal.message}`);
      if (!p.some((x) => x.level === "error")) expect(roundTrip(m)).toEqual(normalize(m)); // accepted ⇒ representable
    }
  }, 120000);
  // 3. dates in years 0000–0099
  test("isDate handles every year 0000–9999", () => {
    expect([isDate("0099-01-01"), isDate("0096-02-29"), isDate("0099-02-29"), isDate("2100-02-29"), isDate("2000-02-29"), isDate("0000-02-29")]).toEqual([true, true, false, false, true, true]);
    const m: CycleLog = { bleeding: [{ date: "0099-01-01", value: "light" }] };
    expect(errors(m).find((e) => e.path === "bleeding[0].date")!.message).toMatch(/outside 2000-01-01/);
  });
  // 4. number spellings
  test("number spelling: integers on integer fields, plain decimals on decimal fields, never -0 or scientific notation", () => {
    for (const bad of ["1e-400", "2.0", "1e1", "-0", "0.5"]) expect(validateJson(`{"pain":[{"date":"2026-01-01","value":${bad}}]}`).length).toBeGreaterThan(0);
    expect(validateJson(`{"pain":[{"date":"2026-01-01","value":3},{"date":"2026-01-02","value":0}]}`)).toEqual([]);
    expect(validateJson(`{"bbt":{"unit":"Cel","entries":[{"date":"2026-01-01","value":36.50},{"date":"2026-01-02","value":37}]}}`)).toEqual([]);
    for (const bad of ["36.500", "3.65e1", "-0.0"]) expect(validateJson(`{"bbt":{"unit":"Cel","entries":[{"date":"2026-01-01","value":${bad}}]}}`).length).toBeGreaterThan(0);
    expect(validateJson(`{"medications":[{"date":"2026-01-01","code":"ibuprofen","status":"taken","dose":{"value":12.50,"unit":"mg"}}]}`)).toEqual([]);
    expect(validateJson(`{"medications":[{"date":"2026-01-01","code":"ibuprofen","status":"taken","dose":{"value":1e2,"unit":"mg"}}]}`).length).toBeGreaterThan(0);
    expect(validateJson(`{"custom":[{"code":{"coding":[{"system":"urn:x","code":"q"}]},"valueType":"quantity","unit":"mg","entries":[{"date":"2026-01-01","value":0.000001}]}]}`)).toEqual([]);
    expect(validateJson(`{"custom":[{"code":{"coding":[{"system":"urn:x","code":"q"}]},"valueType":"quantity","unit":"mg","entries":[{"date":"2026-01-01","value":0.0000001}]}]}`).length).toBeGreaterThan(0);
    expect(validateJson(`{"symptoms":[{"date":"2026-01-01","value":{"coding":[{"system":"urn:x","code":"a","display":"x 1e5 -0 2.0"}]}}]}`)).toEqual([]); // numbers inside strings are text
    const m: CycleLog = { pain: [{ date: "2026-01-02", value: -0 }] };
    expect(errors(m).map((e) => e.message).join()).toMatch(/-0 is not allowed/);
    m.pain = [{ date: "2026-01-02", value: 2 ** 53 }];
    expect(errors(m).map((e) => e.path)).toContain("pain[0].value");
  });
  // 5. unknown fields
  test("unknown fields are reported at every level", () => {
    const m: any = {
      bleeding: [{ date: "2026-01-01", value: "light" }],
      note: "hi",
      bbt: { unit: "Cel", time: null, offset: null, entries: [{ date: "2026-01-01", value: 36.5 }], device: "x" },
      medications: [{ date: "2026-01-01", code: "ibuprofen", status: "taken", dose: 1 }],
      intervals: [{ kind: "ring", start: "2026-01-01", end: "2026-01-02", note: 1 }, { kind: "patch", code: { coding: [{ system: "urn:x", code: "y" }] }, value: { coding: [{ system: "urn:x", code: "z" }] }, start: "2026-01-01", end: "2026-01-02" }],
      procedures: [{ date: "2026-01-01", code: "iud-insertion", by: "x" }],
      source: { name: "A", vendor: "x" },
      conditions: [{ code: "uterine-fibroids", severity: "mild" }],
      answers: [{ date: "2026-01-01", question: "periods-per-year", value: 12, unit: "/a" }],
      skinTemp: { kind: "deviation", unit: "Cel", entries: [{ date: "2026-01-01", value: 0.1 }], baseline: 34 },
      custom: [{ code: { coding: [{ system: "urn:x", code: "b" }] }, valueType: "boolean", unit: "mg", entries: [{ date: "2026-01-01", value: true }] }],
      patient: { family: "X", mrn: "1" },
    };
    const paths = errors(m).map((e) => e.path);
    for (const p of ["note", "bbt.device", "medications[0].dose", "intervals[0].note", "intervals[1]", "procedures[0].by", "custom[0].unit", "patient.mrn",
      "source.vendor", "conditions[0].severity", "answers[0].unit", "skinTemp.baseline"]) expect(paths).toContain(p);
  });
});

describe("mapping round trip", () => {
  test("fromBundle(toBundle(m)) = normalize(m) on all samples", () => {
    for (const s of SAMPLES) expect(roundTrip(s.model)).toEqual(normalize(s.model));
  });
  test("round trip on 300 random models (general escapes, custom series, displays)", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const m = randomModel(seed);
      expect(errors(m)).toEqual([]);
      expect(roundTrip(m)).toEqual(normalize(m));
    }
  }, 120000);
  test("round trip at the limits: 32 custom series, 64 concepts per day, longest systems, codes and displays, extreme quantities", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const m = randomModel(seed, true);
      expect(errors(m)).toEqual([]);
      const n = normalize(m);
      expect(n.custom!.length).toBeGreaterThan(25);
      expect(roundTrip(m)).toEqual(n);
    }
  }, 120000);
  test("edge cases: 1 day, max span, multi-year, leap day, empty, history dates up to 2150", () => {
    const one: CycleLog = { bleeding: [{ date: "2028-02-29", value: "heavy" }] };
    const maxStart = addDays("2099-12-31", -(MAX_DAYS - 1));
    const max: CycleLog = {
      bleeding: [{ date: maxStart, value: "light" }, { date: "2099-12-31", value: "no-bleeding" }],
      intervals: [{ kind: "pregnant", start: maxStart, end: "2099-12-31" }],
      procedures: [{ date: "2150-05-18", code: "iud-insertion" }],
      conditions: [{ code: sct("237055002"), status: "active", onset: "2150-05-18" }],
      exportedAt: "2099-12-31T23:59:59+00:00",
    };
    expect(datedSpan(max)).toEqual({ start: maxStart, end: "2099-12-31", days: MAX_DAYS });
    const tenYrBleeding: ObservationEntry<any>[] = [];
    for (let d = 0; d < 3650; d += 28) {
      for (let k = 0; k < 5 && d + k < 3650; k++) tenYrBleeding.push({ date: addDays("2016-01-01", d + k), value: k === 0 ? "light" : k <= 2 ? "moderate" : "spotting" });
    }
    const tenYr: CycleLog = { bleeding: tenYrBleeding };
    const empty = emptyModel();
    for (const m of [one, max, tenYr, empty]) {
      expect(errors(m)).toEqual([]);
      expect(schemaCheck(viaJson(m))).toEqual([]);
      expect(roundTrip(m)).toEqual(normalize(m));
    }
    expect(toBundle(max).entry.at(-1).resource.effectiveDateTime).toBe("2099-12-31");
  });
  test("a large Bundle is produced, and only the fact limit refuses a model", () => {
    const codes: CodeableConcept[] = Array.from({ length: 64 }, (_, i) => ({ coding: [{ system: `urn:example:${"x".repeat(200)}`, code: `${"c".repeat(120)}${i}` }] }));
    const entries: ObservationEntry<CodeableConcept>[] = [];
    for (let d = 0; d < 300; d++) {
      const date = addDays("2026-01-01", d);
      for (const value of codes) entries.push({ date, value });
    }
    const m: CycleLog = { custom: [{ code: { coding: [{ system: "urn:x", code: "big" }] }, valueType: "coded", entries }] };
    expect(validate(m).some((e) => /limit 20000/.test(e.message))).toBe(false);
    expect(stringify(toBundle(m)).length).toBeGreaterThan(4 * 1024 * 1024);
    for (let d = 300; d < 400; d++) {
      const date = addDays("2026-01-01", d);
      for (const value of codes) entries.push({ date, value });
    }
    expect(validate(m).some((e) => /limit 20000/.test(e.message))).toBe(true);
  });
  test("fromBundle accepts any addressing and order the profiles allow, and nothing else", () => {
    const rnd = rng(77);
    const shuffle = (a: any[]) => { for (let i = a.length - 1; i > 0; i--) { const j = rnd.int(0, i); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const kinds = ["urn:uuid", "rest", "ids"] as const;
    for (const s of [SAMPLES[0], SAMPLES.find((x) => x.name === "calendar-only")!, SAMPLES.find((x) => x.name === "bp-twice-daily")!]) {
      const want = normalize(s.model);
      for (const kind of kinds) {
        const b = JSON.parse(stringify(toBundle(s.model)));
        const uuid = (i: number) => `urn:uuid:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
        const patient = b.entry[0], device = b.entry[1]?.resource.resourceType === "Device" ? b.entry[1] : null;
        b.entry.forEach((e: any, i: number) => {
          e.resource.id = `r${i}`;
          e.fullUrl = kind === "urn:uuid" ? uuid(i) : kind === "rest" ? `https://example.org/fhir/${e.resource.resourceType}/r${i}` : `resource:${i}`;
          e.resource.meta = { profile: [PROFILE_URL(profileNameOf(e.resource)!)] };
        });
        const ref = (e: any) => (kind === "rest" ? `${e.resource.resourceType}/${e.resource.id}` : e.fullUrl);
        for (const e of b.entry) {
          if (e.resource.subject) e.resource.subject = { reference: ref(patient) };
          if (e.resource.asserter) e.resource.asserter = { reference: ref(patient) };
          if (e.resource.device) e.resource.device = { reference: ref(device) };
        }
        if (b.meta) b.meta.tag = [{ system: SUBSETTED.system, code: SUBSETTED.code }];
        b.meta = { ...(b.meta ?? {}), profile: [PROFILE_URL("bundle")] };
        shuffle(b.entry);
        expect(fromBundle(b)).toEqual(want);
        const c1 = structuredClone(b); c1.entry.find((e: any) => e.resource.resourceType === "Observation").resource.meta.profile = [PROFILE_URL("pain-x")];
        expect(() => fromBundle(c1)).toThrow();
        const c2 = structuredClone(b); c2.entry.find((e: any) => e.resource.subject).resource.subject = { reference: "Patient/nobody" };
        expect(() => fromBundle(c2)).toThrow();
        const c3 = structuredClone(b); c3.entry[1].fullUrl = c3.entry[0].fullUrl;
        expect(() => fromBundle(c3)).toThrow();
        const pat = b.entry.find((e: any) => e.resource.resourceType === "Patient");
        const c4 = structuredClone(b); c4.entry.find((e: any) => e.resource.subject).resource.subject = { reference: kind === "rest" ? `Patient/${pat.resource.id}/_history/1` : `Patient/${pat.resource.id}` };
        expect(() => fromBundle(c4)).toThrow();
      }
    }
  });
  test("toBundle writes fresh reference objects into every fact", () => {
    const m: CycleLog = { bleeding: [{ date: "2026-01-01", value: "light" }], pain: [{ date: "2026-01-01", value: 3 }], source: { name: "App" } };
    const b = toBundle(m);
    b.entry[2].resource.subject.reference = "changed";
    b.entry[2].resource.device.reference = "changed";
    expect(SUBJECT).toEqual({ reference: "resource:0" });
    expect(b.entry[3].resource.subject).toEqual({ reference: "resource:0" });
    expect(b.entry[3].resource.device).toEqual({ reference: "resource:1" });
  });
  test("fromBundle rejects what the model forbids", () => {
    const m: CycleLog = { bleeding: [{ date: "2026-01-01", value: "light" }, { date: "2026-01-02", value: "flow-none" }] };
    const b = toBundle(m);
    const find = (b: any, d: string, code: string) => b.entry.find((e: any) => e.resource.effectiveDateTime === d && e.resource.code.coding[0].code === code);
    const variants: ((b: any) => void)[] = [
      (b) => { b.entry = b.entry.filter((e: any) => e !== find(b, "2026-01-01", "menstrual-bleeding")); },
      (b) => { find(b, "2026-01-02", "menstrual-bleeding").resource.valueBoolean = true; },
      (b) => { find(b, "2026-01-01", "menstrual-bleeding").resource.valueBoolean = false; },
      (b) => { find(b, "2026-01-01", "menstrual-bleeding").resource.code.coding[0].display = "Bleeding"; },
      (b) => { find(b, "2026-01-01", "menstrual-flow").resource.valueCodeableConcept.coding[0].display = "Light"; },
      (b) => { b.entry[1].resource.subject = { reference: "Patient/x" }; },
      (b) => { delete b.entry[1].resource.subject; },
      (b) => { b.entry[0].resource = { resourceType: "Patient" }; },
      (b) => { b.entry[0].resource.active = true; },
      (b) => { b.timestamp = "2026-01-01T12:00:00Z"; },
      (b) => { b.timestamp = "2026-01-01T12:00+00:00"; },
    ];
    for (const v of variants) { const c = structuredClone(b); v(c); expect(() => fromBundle(c)).toThrow(); }
    expect(fromBundle(structuredClone(b))).toEqual(normalize(m));
    const c = structuredClone(b), dup = structuredClone(find(c, "2026-01-01", "menstrual-bleeding")); dup.fullUrl = "urn:uuid:00000000-0000-4000-8000-000000000001"; c.entry.push(dup);
    const m2: CycleLog = { bleeding: [{ date: "2026-01-01", value: "light" }, { date: "2026-01-01", value: "bleeding" }, { date: "2026-01-02", value: "flow-none" }] };
    expect(fromBundle(c)).toEqual(normalize(m2));
  });
});

describe("built-ins are spellings of custom series", () => {
  const factsOf = (b: any, codeKey: string) => b.entry.map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "Observation" && r.code.coding?.[0] && key(r.code.coding[0]) === codeKey).map((r: any) => stringify({ ...r, code: undefined }));
  const model = SAMPLES.find((s) => s.name === "power-tracker")!.model;
  const xCode: CodeableConcept = { coding: [{ system: "urn:t", code: "x" }] };
  const cases: [string, (m: CycleLog) => CustomSeries, string][] = [
    ["pain", (m) => ({ code: xCode, valueType: "quantity", unit: "{score}", entries: m.pain ?? [] }), key(OBS.pain)],
    ["sleep", (m) => ({ code: xCode, valueType: "quantity", unit: "min", entries: m.sleep ?? [] }), key(OBS.sleep)],
    ["mood", (m) => ({ code: xCode, valueType: "coded", entries: (m.mood ?? []).map((e) => ({ date: e.date, value: { coding: [{ system: SYS.proposed, code: `valence-${e.value}` }] } })) }), key(OBS.mood)],
    ["mucus", (m) => ({ code: xCode, valueType: "coded", entries: (m.mucus ?? []).map((e) => ({ date: e.date, value: { coding: [{ system: SYS.proposed, code: `mucus-${e.value}` }] } })) }), key(OBS.mucus)],
    ["symptoms", (m) => ({ code: xCode, valueType: "coded", entries: (m.symptoms ?? []).map((e) => ({ date: e.date, value: typeof e.value === "string" ? { coding: [keyToCoding(SYMPTOM_KEY_BY_KIND[e.value])] } : e.value })) }), key(OBS.symptom)],
    ["pill", () => ({ code: xCode, valueType: "boolean", entries: (generate({ persona: "combined-pill" }).pill ?? []).map((e) => ({ date: e.date, value: e.value === "taken" })) }), key(OBS.pill)],
  ];
  for (const [name, toCustom, builtinCode] of cases) {
    test(`${name}: same facts (apart from Observation.code) as the equivalent custom series`, () => {
      const src = name === "pill" ? generate({ persona: "combined-pill" }) : model;
      const custom: CycleLog = { bleeding: [{ date: "2026-01-01", value: "light" }], source: src.source, custom: [toCustom(src)] };
      const a = factsOf(toBundle(src), builtinCode), b = factsOf(toBundle(custom), "urn:t|x");
      expect(a.length).toBeGreaterThan(10);
      expect([...b].sort()).toEqual([...a].sort());
    });
  }
});

describe("determinism and canonical form", () => {
  test("samples are deterministic and match golden.json", async () => {
    for (const p of PERSONAS) expect(JSON.stringify(generate({ persona: p }))).toBe(JSON.stringify(generate({ persona: p })));
    const golden = JSON.parse(await Bun.file(`${import.meta.dir}/golden.json`).text());
    expect(goldenNow()).toEqual(golden);
  });
  test("stringify is independent of key insertion order", () => {
    const shuffle = (v: any): any => Array.isArray(v) ? v.map(shuffle)
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, shuffle(x)])) : v;
    for (const m of [...SAMPLES.map((s) => s.model), randomModel(7, true)]) {
      const txt = stringify(toBundle(m));
      expect(stringify(shuffle(JSON.parse(txt)))).toBe(txt);
      expect(txt).toBe(stringify(toBundle(m)));
    }
  });
  test("canonical form shape: Patient, Device, conditions, procedures, then dated facts in order", () => {
    for (const s of SAMPLES) {
      const b = toBundle(s.model);
      expect(Object.keys(b)).toEqual(s.model.exportedAt ? ["resourceType", "type", "timestamp", "entry"] : ["resourceType", "type", "entry"]);
      b.entry.forEach((e: any, i: number) => expect(e.fullUrl).toBe(`resource:${i}`));
      expect(b.entry[0].resource.resourceType).toBe("Patient");
      if (!s.model.patient) expect(b.entry[0].resource).toEqual({ resourceType: "Patient", id: "0" });
      else expect(b.entry[0].resource.id).toBeUndefined();
      const bodyStart = s.model.source ? 2 : 1;
      if (s.model.source) expect(b.entry[1].resource.resourceType).toBe("Device");
      const rest = b.entry.slice(bodyStart).map((e: any) => e.resource);
      for (const r of rest) {
        expect(["Observation", "MedicationStatement", "Procedure", "Condition"]).toContain(r.resourceType);
        expect(r.subject).toEqual(SUBJECT);
        if (r.resourceType === "Observation") expect(r.device).toEqual(s.model.source ? { reference: "resource:1" } : undefined);
      }
      const kinds = rest.map((r: any) => r.resourceType === "Condition" ? 0 : r.resourceType === "Procedure" ? 1 : 2);
      expect([...kinds].sort()).toEqual(kinds);
      const procDates = rest.filter((r: any) => r.resourceType === "Procedure").map((r: any) => r.performedDateTime.slice(0, 10));
      expect([...procDates].sort()).toEqual(procDates);
      const days = rest.filter((_: any, i: number) => kinds[i] === 2).map((r: any) => (r.effectiveDateTime ?? r.effectivePeriod?.start).slice(0, 10));
      expect([...days].sort()).toEqual(days);
    }
    expect(new Set(KEY_ORDER).size).toBe(KEY_ORDER.length);
  });
  test("coarsen keeps models valid and only coarsens what it is asked to", () => {
    const m = SAMPLES[0].model;
    const c = coarsen(m, { sleepStep: 60, moodPoints: 3, bbtStep: 10 });
    expect(errors(c)).toEqual([]);
    expect(c.sleep!.every((e) => e.value % 60 === 0)).toBe(true);
    const moodVals = c.mood!.map((e) => e.value) as string[];
    expect(new Set(moodVals)).toEqual(new Set(["unpleasant", "neutral", "pleasant"].filter((x) => moodVals.includes(x))));
    expect(c.bbt!.entries.every((e) => toHundredths(e.value)! % 10 === 0)).toBe(true);
    expect(c.energy).toEqual(normalize(m).energy);
  });
  test("coarsen grids wearable temperature and volume", () => {
    const m = SAMPLES.find((s) => s.name === "wearable")!.model;
    const c = coarsen(m, { skinTempStep: 5 });
    expect(c.skinTemp!.entries.every((e) => toHundredths(e.value)! % 5 === 0)).toBe(true);
    const k = coarsen(SAMPLES.find((s) => s.name === "smart-cup-hmb")!.model, { volumeStep: 10 });
    expect(k.volume!.every((e) => e.value % 10 === 0)).toBe(true);
    expect(errors(c)).toEqual([]); expect(errors(k)).toEqual([]);
  });
  test("persona (j) is the calendar fixture with no explicit negatives", async () => {
    expect(await Bun.file(`${import.meta.dir}/fixtures/ics/calendar-year.ics`).text()).toBe(CALENDAR_YEAR_ICS);
    const j = SAMPLES.find((s) => s.name === "calendar-only")!.model;
    const vals = j.bleeding!.map((e) => e.value);
    expect(vals.some((b) => b === "no-bleeding" || b === "flow-none")).toBe(false);
    expect(vals.length).toBeGreaterThan(50);
  });
  test("coarsen rounds sleep at 15 minutes and leaves escape mood values unchanged", () => {
    const m: CycleLog = {
      bleeding: [{ date: "2026-01-01", value: "light" }],
      sleep: [{ date: "2026-01-01", value: 437 }, { date: "2026-01-02", value: 444 }, { date: "2026-01-03", value: 1438 }],
      mood: [{ date: "2026-01-01", value: "slightly-pleasant" }, { date: "2026-01-02", value: { coding: [{ system: "urn:x", code: "calm" }] } }],
    };
    const c = coarsen(m, { sleepStep: 15, moodPoints: 3 });
    expect(c.sleep).toEqual([{ date: "2026-01-01", value: 435 }, { date: "2026-01-02", value: 450 }, { date: "2026-01-03", value: 1440 }]);
    expect(c.mood).toEqual([{ date: "2026-01-01", value: "pleasant" }, { date: "2026-01-02", value: { coding: [{ system: "urn:x", code: "calm" }] } }]);
    expect(errors(c)).toEqual([]);
  });
});

describe("Observation shape of the built-in facts", () => {
  const obsOf = (b: any) => b.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Observation");
  const is = (r: any, c: { system: string; code: string }) => !!r.code.coding?.[0] && key(r.code.coding[0]) === key(c);
  test("codes, displays, value types, exactly one value[x]", () => {
    for (const s of SAMPLES) for (const r of obsOf(toBundle(s.model))) {
      expect(r.status).toBe("final");
      if (r.code.coding) expect(r.code.coding).toHaveLength(1);
      else expect(typeof r.code.text).toBe("string");
      const values = Object.keys(r).filter((k) => k.startsWith("value"));
      const isTemp = is(r, OBS.bbt) || is(r, OBS.skinTempDeviation) || is(r, OBS.skinTempAbsolute);
      if (r.component && !isTemp) { expect(values).toHaveLength(0); expect(r.component.length).toBeGreaterThan(0); }
      else expect(values).toHaveLength(1);
      for (const [k, type] of [["bleeding", "valueBoolean"], ["flow", "valueCodeableConcept"], ["symptom", "valueCodeableConcept"], ["pain", "valueQuantity"], ["bbt", "valueQuantity"]] as const) {
        const c = (OBS as any)[k];
        if (!is(r, c)) continue;
        expect(r.code.coding[0]).toEqual({ system: c.system, code: c.code, display: c.display });
        expect(values[0]).toBe(type);
        expect(r.effectiveDateTime).toMatch(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/);
        if (k === "pain") { expect(r.valueQuantity).toEqual({ value: r.valueQuantity.value, unit: "{score}", system: SYS.ucum, code: "{score}" }); expect(Number.isInteger(r.valueQuantity.value)).toBe(true); }
        if (k === "bbt") {
          expect(r.category).toBeUndefined();
          expect(["Cel", "[degF]"]).toContain(r.valueQuantity.code);
          expect(r.valueQuantity.unit).toBe(r.valueQuantity.code);
        }
        if (k === "flow") expect(r.valueCodeableConcept.coding[0].system).toBe(SYS.proposed);
      }
      expect(r.subject).toEqual(SUBJECT);
      const vital = !!r.code.coding?.[0] && R4_VITAL_SIGN_CODES.has(conceptKey(r.code.coding[0].system, r.code.coding[0].code));
      if (vital) expect(r.category).toEqual([{ coding: [{ system: SYS.obsCat, code: "vital-signs", display: "Vital Signs" }] }]);
      else expect(r.category).toBeUndefined();
    }
  });
  test("bleeding + flow pairing and no negative from absence", () => {
    for (const s of SAMPLES) {
      const facts = obsOf(toBundle(s.model));
      const byDay = new Map<string, any[]>();
      for (const r of facts) if (r.effectiveDateTime) byDay.set(r.effectiveDateTime, [...(byDay.get(r.effectiveDateTime) ?? []), r]);
      let falses = 0, trues = 0;
      for (const [, rs] of byDay) {
        const bl = rs.filter((r: any) => is(r, OBS.bleeding)), fl = rs.filter((r: any) => is(r, OBS.flow));
        expect(bl.length).toBeLessThanOrEqual(1);
        expect(fl.length).toBeLessThanOrEqual(1);
        if (fl.length) { expect(bl).toHaveLength(1); expect(bl[0].valueBoolean).toBe(fl[0].valueCodeableConcept.coding[0].code !== "flow-none"); }
        if (bl.length) bl[0].valueBoolean ? trues++ : falses++;
      }
      const m = s.model;
      expect(falses).toBe((m.bleeding ?? []).filter((e) => e.value === "no-bleeding" || e.value === "flow-none").length);
      expect(trues).toBe((m.bleeding ?? []).filter((e) => e.value !== "no-bleeding" && e.value !== "flow-none").length);
      const count = (c: any) => facts.filter((r: any) => is(r, c)).length;
      expect(count(OBS.pain)).toBe((m.pain ?? []).length);
      expect(count(OBS.symptom)).toBe((m.symptoms ?? []).length);
      expect(count(OBS.bbt)).toBe((m.bbt?.entries ?? []).length);
      expect(count(OBS.mucus)).toBe((m.mucus ?? []).length);
      expect(count(OBS.sex)).toBe((m.sex ?? []).length);
      expect(count(OBS.sleep)).toBe((m.sleep ?? []).length);
      expect(count(OBS.pill)).toBe((m.pill ?? []).length);
    }
  });
});

describe("terminology", () => {
  test("every emitted code is verified, proposed (defined in CodeSystem-cycle-log.json), or a .invalid app code", () => {
    const ok = new Set(verified.rows.filter((r: any) => r.ok && !r.inactive).map((r: any) => `${r.system}|${r.code}`));
    const other = new Set([`${SYS.obsCat}|vital-signs`]);
    const seen = new Set<string>();
    const visit = (v: any) => {
      if (Array.isArray(v)) return v.forEach(visit);
      if (v && typeof v === "object") { if (typeof v.system === "string" && typeof v.code === "string") seen.add(`${v.system}|${v.code}`); Object.values(v).forEach(visit); }
    };
    for (const s of SAMPLES) visit(toBundle(s.model));
    for (const k of seen) {
      const { system, code } = parseConcept(k.startsWith("http://snomed.info/sct|") ? k.slice(23) : k);
      const good = ok.has(k) || other.has(k) || (system === SYS.proposed && proposedCodes.has(code)) || /\.invalid\//.test(system);
      if (!good) throw new Error(`unverified code ${k}`);
    }
    expect(seen.size).toBeGreaterThan(80);
  });
  test("the published CodeSystem defines every concept emitted under it, and no Bundle depends on another guide's CodeSystem", () => {
    for (const c of proposed.concept) expect({ code: c.code, definition: typeof c.definition === "string" && c.definition.length > 10 }).toEqual({ code: c.code, definition: true });
    for (const s of SAMPLES) expect(stringify(toBundle(s.model))).not.toContain("cycle.fhir.me");
    for (let seed = 1; seed <= 10; seed++) expect(stringify(toBundle(randomModel(seed)))).not.toContain("cycle.fhir.me");
  });
});

describe("R4 structure (offline checker)", () => {
  const have = DEFAULT_DEF_FILES.length > 0 && DEFAULT_DEF_FILES.every((f) => existsSync(f));
  test.skipIf(!have)("samples and random models pass the structural check", async () => {
    const defs = await loadDefs();
    for (const s of SAMPLES) expect(checkBundle(toBundle(s.model), defs)).toEqual([]);
    for (let seed = 1; seed <= 20; seed++) expect(checkBundle(toBundle(randomModel(seed)), defs)).toEqual([]);
    expect(checkBundle(toBundle(randomModel(3, true)), defs)).toEqual([]);
    const b = toBundle(SAMPLES[0].model);
    b.entry[2].resource.valueFoo = 1;
    expect(checkBundle(b, defs).length).toBeGreaterThan(0);
  }, 120000);
});

describe("JSON Schema (model.schema.json) accepts everything validate accepts", () => {
  test("every sample, raw and normalized", () => {
    for (const x of SAMPLES) {
      expect({ name: x.name, problems: schemaCheck(viaJson(x.model)) }).toEqual({ name: x.name, problems: [] });
      expect({ name: x.name, problems: schemaCheck(viaJson(normalize(x.model))) }).toEqual({ name: x.name, problems: [] });
    }
  });
  test("300 random models and the limits models", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const m = randomModel(seed, seed % 30 === 0);
      expect(errors(m)).toEqual([]);
      expect({ seed, problems: schemaCheck(viaJson(m)) }).toEqual({ seed, problems: [] });
    }
  }, 120000);
  test("fuzz: no model validate accepts is rejected by the schema", () => {
    const r = rng(777);
    let accepted = 0, rejectedByBoth = 0, rejectedByValidateOnly = 0;
    for (let i = 0; i < 1000; i++) {
      const m: any = viaJson(randomModel(i % 60 + 1));
      const keys = Object.keys(m);
      for (let k = r.int(0, 2); k > 0; k--) {
        const f = r.pick(keys);
        const v = m[f];
        if (Array.isArray(v) && v.length) {
          v[r.int(0, v.length - 1)] = r.pick([null, "x", 5, -3, 2.5, true, [], {}, { date: "2026-01-01", value: "light" }, { system: "urn:x", code: "y" }]);
        } else {
          m[f] = r.pick([null, 0, "x", [], {}, LIMITS.maxDays + 1, "2026-02-30"]);
        }
      }
      const valid = errors(m).length === 0, schemaOk = schemaCheck(viaJson(m)).length === 0;
      if (valid) { accepted++; if (!schemaOk) throw new Error(`schema rejects a valid model: ${JSON.stringify(schemaCheck(viaJson(m)).slice(0, 3))}`); }
      else if (schemaOk) rejectedByValidateOnly++; else rejectedByBoth++;
    }
    expect(accepted).toBeGreaterThan(50);
    expect(rejectedByBoth).toBeGreaterThan(rejectedByValidateOnly);
  }, 120000);
});

describe("ConditionStatus (all 6 FHIR R4 condition-clinical codes), Bleeding escapes, and embedded shlink", () => {
  const SAMPLE_KEY = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";

  test("all 6 ConditionStatus codes validate, pass JSON Schema, round-trip toBundle/fromBundle, and round-trip cycle-log.wasm", async () => {
    const m: CycleLog = {
      conditions: CONDITION_STATUS.map((status, i) => ({
        code: i % 2 === 0 ? "pcos" : { text: `Condition ${status}` },
        status,
        onset: `${2020 + i}`,
      })),
    };
    expect(errors(m)).toEqual([]);
    expect(schemaCheck(viaJson(m))).toEqual([]);
    const bdl = toBundle(m);
    const conds = bdl.entry.filter((e: any) => e.resource.resourceType === "Condition").map((e: any) => e.resource);
    expect(conds.map((c: any) => c.clinicalStatus.coding[0].code).sort()).toEqual([...CONDITION_STATUS].sort());
    expect(fromBundle(JSON.parse(stringify(bdl)))).toEqual(normalize(m));

    const encRes = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(m));
    expect(encRes.status).toBe(ST.OK);
    const decRes = await callCodecExport(cycleLogMod, "shc_decode", encRes.bytes);
    expect(decRes.status).toBe(ST.OK);
    expect(decRes.text).toBe(stringify(bdl));
  });

  test("Bleeding | CodeableConcept escape emits verbatim menstrual-flow valueCodeableConcept, folds built-in flow codes, and round-trips WASM", async () => {
    const m: CycleLog = {
      bleeding: [
        { date: "2026-02-01", value: "light" },
        { date: "2026-02-01T14:30-05:00", value: { coding: [{ system: "https://app.example/flow", code: "breakthrough", display: "Breakthrough bleeding" }], text: "Mid-cycle breakthrough" } },
        { date: "2026-02-02", value: { text: "Brown spotting after exercise" } },
        // Built-in flow code without text folds canonically back to keyword "heavy"
        { date: "2026-02-03", value: { coding: [{ system: SYS.proposed, code: "flow-heavy" }] } },
        { date: "2026-02-04", value: "no-bleeding" },
      ],
    };
    expect(errors(m)).toEqual([]);
    expect(schemaCheck(viaJson(m))).toEqual([]);
    const norm = normalize(m);
    expect(norm.bleeding![3]!.value).toBe("heavy");

    const bdl = toBundle(m);
    const flowObs = bdl.entry.map((e: any) => e.resource).filter((r: any) => r.code?.coding?.[0]?.code === "menstrual-flow");
    expect(flowObs.length).toBe(4); // light, breakthrough escape, text-only escape, heavy
    const escCoded = flowObs.find((r: any) => r.valueCodeableConcept?.coding?.[0]?.code === "breakthrough");
    expect(escCoded.valueCodeableConcept).toEqual({
      coding: [{ system: "https://app.example/flow", code: "breakthrough", display: "Breakthrough bleeding" }],
      text: "Mid-cycle breakthrough",
    });
    const escText = flowObs.find((r: any) => r.valueCodeableConcept?.text === "Brown spotting after exercise");
    expect(escText.valueCodeableConcept).toEqual({ text: "Brown spotting after exercise" });
    expect(fromBundle(JSON.parse(stringify(bdl)))).toEqual(norm);

    const encRes = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(m));
    expect(encRes.status).toBe(ST.OK);
    const decRes = await callCodecExport(cycleLogMod, "shc_decode", encRes.bytes);
    expect(decRes.status).toBe(ST.OK);
    expect(decRes.text).toBe(stringify(bdl));
  });

  test("embedded shlink: clinical-only -> bare Bundle, clinical+shlink -> {bundle, shlink}, shlink-only -> {shlink}", async () => {
    const shl: ShlInput = {
      url: "https://shl.example.org/m/k9x2v4p8q1r7n5m3",
      key: SAMPLE_KEY,
      exp: 1798761600,
      flag: "LP",
      label: "Full OB-GYN Cycle Chart",
    };

    // 1. Clinical-only (0 extra bytes: lead byte top 2 bits != 3)
    const clinicalOnly: CycleLog = { bleeding: [{ date: "2026-03-01", value: "moderate" }], conditions: [{ code: "pcos", status: "remission" }] };
    const eClin = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(clinicalOnly));
    expect(eClin.status).toBe(ST.OK);
    expect(eClin.bytes[0]! >> 6).not.toBe(3);
    const dClin = await callCodecExport(cycleLogMod, "shc_decode", eClin.bytes);
    expect(dClin.status).toBe(ST.OK);
    expect(dClin.text).toBe(stringifyCardContents(clinicalOnly));
    expect(JSON.parse(dClin.text).resourceType).toBe("Bundle");

    // 2. Clinical + shlink (0xC1 header -> { bundle, shlink })
    const both: CycleLog = { ...clinicalOnly, shlink: shl };
    expect(errors(both)).toEqual([]);
    expect(schemaCheck(viaJson(both))).toEqual([]);
    const eBoth = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(both));
    expect(eBoth.status).toBe(ST.OK);
    expect(eBoth.bytes[0]).toBe(0xc1);
    const dBoth = await callCodecExport(cycleLogMod, "shc_decode", eBoth.bytes);
    expect(dBoth.status).toBe(ST.OK);
    expect(dBoth.text).toBe(stringifyCardContents(both));
    expect(JSON.parse(dBoth.text)).toEqual(toCardContents(both));

    // 3. { shlink } only (0xC0 header -> { shlink })
    const linkOnly: CycleLog = { shlink: shl };
    expect(errors(linkOnly)).toEqual([]);
    expect(schemaCheck(viaJson(linkOnly))).toEqual([]);
    const eLink = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(linkOnly));
    expect(eLink.status).toBe(ST.OK);
    expect(eLink.bytes[0]).toBe(0xc0);
    const dLink = await callCodecExport(cycleLogMod, "shc_decode", eLink.bytes);
    expect(dLink.status).toBe(ST.OK);
    expect(dLink.text).toBe(stringifyCardContents(linkOnly));
    expect(JSON.parse(dLink.text)).toEqual({ shlink: shl });

    // Non-HTTPS URL + custom flag + minimal optional fields
    const linkCustom: CycleLog = { shlink: { url: "http://local.example/shl/1", key: SAMPLE_KEY, flag: "X" } };
    expect(errors(linkCustom)).toEqual([]);
    expect(schemaCheck(viaJson(linkCustom))).toEqual([]);
    const eCustom = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(linkCustom));
    expect(eCustom.status).toBe(ST.OK);
    expect(eCustom.bytes[0]).toBe(0xc0);
    const dCustom = await callCodecExport(cycleLogMod, "shc_decode", eCustom.bytes);
    expect(dCustom.status).toBe(ST.OK);
    expect(dCustom.text).toBe(stringifyCardContents(linkCustom));

    // Empty clinical fields alongside shlink normalize to link-only (0xC0)
    const emptyPlusLink: CycleLog = { bleeding: [], reduced: false, patient: {}, shlink: shl };
    const eEmptyLink = await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(emptyPlusLink));
    expect(eEmptyLink.status).toBe(ST.OK);
    expect(Buffer.from(eEmptyLink.bytes).equals(Buffer.from(eLink.bytes))).toBe(true);

    // Unsupported header 0xC2 rejected with UNSUPPORTED
    expect((await callCodecExport(cycleLogMod, "shc_decode", new Uint8Array([0xc2, 0x00]))).status).toBe(ST.UNSUPPORTED);

    // Invalid shlink inputs rejected by both validate() and WASM
    const badShlinks: any[] = [
      { shlink: { url: "https://", key: SAMPLE_KEY } },
      { shlink: { url: "https://shl.example/1", key: "short" } },
      { shlink: { url: "https://shl.example/1", key: SAMPLE_KEY.slice(0, 42) + "B" } }, // non-zero trailing pad bits
      { shlink: { url: "https://shl.example/1", key: SAMPLE_KEY, exp: -1 } },
      { shlink: { url: "https://shl.example/1", key: SAMPLE_KEY, flag: "" } },
      { shlink: { url: "https://shl.example/1", key: SAMPLE_KEY, label: "" } },
    ];
    for (const bad of badShlinks) {
      expect(errors(bad).length).toBeGreaterThan(0);
      expect((await callCodecExport(cycleLogMod, "shc_encode", JSON.stringify(bad))).status).not.toBe(ST.OK);
    }
  });
});
