/**
 * codec-fixtures.ts — inputs for the codec tests.
 *
 * `randomModel` and the invalid cases (`BAD`) are VERBATIM copies of the
 * generator and the rejection table in cycle-log.test.ts (which does not export
 * them). `copiesMatchSource()` checks the copies against that file's current text,
 * so the codec tests fail loudly if the originals change.
 * Everything below the copies is new: adversarial models for worst-case sizes.
 */
import {
  BLEEDING, CONDITION_KIND, CONDITION_STATUS, ENERGY, INTERVAL_KIND, LIMITS, MAX_DAYS, MED_STATUS, MEDICATION_KIND, MOOD, MUCUS,
  OVULATION_TEST, PILL_LOG, PROCEDURE, QUESTIONS, QUESTION_NAMES, SEX, SYMPTOM_KIND, SYS, TEST_RESULT, addDays,
  answerNames, ccToKey, datePart, datedSpan, emptyModel, fromDecimalParts, fromHundredths, isCodedQuestion, normalize,
  perDaySeries,
  type CodeableConcept, type ConditionKind, type CustomSeries, type CycleLog, type MedEntry, type MedicationKind,
  type ObservationEntry, type SymptomKind, type TempEntry,
} from "./model-lib.ts";
import { rng } from "./sample.ts";

// ---- verbatim copy 1 (cycle-log.test.ts) ----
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

// ---- end of verbatim copy 1 ----

export { randomModel };

/** The invalid-model table of cycle-log.test.ts: [name, mutate(base), path, message]. */
export function badCases(): { base: () => CycleLog; bad: [string, (m: any) => void, string, RegExp][] } {
// ---- verbatim copy 2 (cycle-log.test.ts) ----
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
// ---- end of verbatim copy 2 ----
  return { base, bad };
}

export async function copiesMatchSource(): Promise<boolean> {
  const src = await Bun.file(new URL("./cycle-log.test.ts", import.meta.url)).text();
  const self = await Bun.file(new URL("./codec-fixtures.ts", import.meta.url)).text();
  const between = (s: string, a: string, b: string) => s.slice(s.indexOf(a) + a.length, s.indexOf(b));
  const c1 = between(self, "// ---- verbatim copy 1 (cycle-log.test.ts) ----\n", "// ---- end of verbatim copy 1 ----");
  const c2 = between(self, "// ---- verbatim copy 2 (cycle-log.test.ts) ----\n", "// ---- end of verbatim copy 2 ----");
  return src.includes(c1) && src.includes(c2);
}

/* ------------------------------------------------------------------ */
/* Adversarial models (no cycle structure, worst cases for the model)   */
/* ------------------------------------------------------------------ */

const APP = "https://adversary.invalid/cs";

/** Every day different, alternating extremes, no relation to any cycle. */
export function alternating(days = 365): CycleLog {
  const bleeding: ObservationEntry<any>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const mood: ObservationEntry<any>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const symptoms: ObservationEntry<SymptomKind>[] = [];
  const bbt: TempEntry[] = [];
  const top10 = SYMPTOM_KIND.slice(0, 10);
  for (let d = 0; d < days; d++) {
    const date = addDays("2026-01-01", d);
    bleeding.push({ date, value: d % 2 ? "heavy" : "no-bleeding" });
    pain.push({ date, value: d % 2 ? 10 : 0 });
    mood.push({ date, value: d % 2 ? "very-pleasant" : "very-unpleasant" });
    sleep.push({ date, value: d % 2 ? 1440 : 0 });
    if (d % 2) for (const value of top10) symptoms.push({ date, value });
    bbt.push({ date, value: d % 2 ? 42 : 34 });
  }
  return normalize({ bleeding, pain, mood, sleep, symptoms, bbt: { unit: "Cel", entries: bbt } });
}

/** Uniformly random values in every built-in series (seeded). */
export function uniformNoise(seed: number, days = 365): CycleLog {
  const r = rng(seed);
  const m = emptyModel();
  const bleeding: ObservationEntry<any>[] = [];
  const pain: ObservationEntry<number>[] = [];
  const mucus: ObservationEntry<any>[] = [];
  const ovulationTest: ObservationEntry<any>[] = [];
  const progesteroneTest: ObservationEntry<any>[] = [];
  const pregnancyTest: ObservationEntry<any>[] = [];
  const sex: ObservationEntry<any>[] = [];
  const mood: ObservationEntry<any>[] = [];
  const energy: ObservationEntry<any>[] = [];
  const sleep: ObservationEntry<number>[] = [];
  const pill: ObservationEntry<any>[] = [];
  const symptoms: ObservationEntry<SymptomKind>[] = [];
  const medications: MedEntry[] = [];
  const bbt: TempEntry[] = [];
  for (let d = 0; d < days; d++) {
    const date = addDays("2026-01-01", d);
    if (r.chance(0.5)) bleeding.push({ date, value: r.pick(BLEEDING) });
    if (r.chance(0.5)) pain.push({ date, value: r.int(0, 10) });
    if (r.chance(0.5)) mucus.push({ date, value: r.pick(MUCUS) });
    if (r.chance(0.5)) ovulationTest.push({ date, value: r.pick(OVULATION_TEST) });
    if (r.chance(0.5)) progesteroneTest.push({ date, value: r.pick(TEST_RESULT) });
    if (r.chance(0.5)) pregnancyTest.push({ date, value: r.pick(TEST_RESULT) });
    if (r.chance(0.5)) sex.push({ date, value: r.pick(SEX) });
    if (r.chance(0.5)) mood.push({ date, value: r.pick(MOOD) });
    if (r.chance(0.5)) energy.push({ date, value: r.pick(ENERGY) });
    if (r.chance(0.5)) sleep.push({ date, value: r.int(0, 1440) });
    if (r.chance(0.5)) pill.push({ date, value: r.pick(PILL_LOG) });
    for (const e of SYMPTOM_KIND) if (r.chance(0.1)) symptoms.push({ date, value: e });
    for (const e of MEDICATION_KIND) if (r.chance(0.2)) medications.push({ date, code: e, status: r.pick(MED_STATUS) });
    if (r.chance(0.5)) bbt.push({ date, value: fromHundredths(r.int(3400, 4200)) });
  }
  m.bleeding = bleeding; m.pain = pain; m.mucus = mucus; m.ovulationTest = ovulationTest;
  m.progesteroneTest = progesteroneTest; m.pregnancyTest = pregnancyTest; m.sex = sex;
  m.mood = mood; m.energy = energy; m.sleep = sleep; m.pill = pill; m.symptoms = symptoms; m.medications = medications;
  if (bbt.length) m.bbt = { unit: "Cel", entries: bbt };
  return normalize(m);
}

/** 32 custom series of every valueType, dense, random (the format's widest content). */
export function maxCustom(seed: number, days = 60): CycleLog {
  const r = rng(seed);
  const custom: CustomSeries[] = [];
  for (let c = 0; c < LIMITS.maxCustomSeries; c++) {
    const code: CodeableConcept = { coding: [{ system: APP, code: `series-${c}` }] };
    const valueType = (["boolean", "coded", "quantity"] as const)[c % 3];
    if (valueType === "boolean") {
      const entries: ObservationEntry<boolean>[] = [];
      for (let d = 0; d < days; d++) entries.push({ date: addDays("2026-01-01", d), value: r.chance(0.5) });
      custom.push({ code, valueType, entries });
    } else if (valueType === "coded") {
      const entries: ObservationEntry<CodeableConcept>[] = [];
      for (let d = 0; d < days; d++) {
        const items = Array.from({ length: r.int(0, 4) }, (_, k) => `v${c}-${r.int(0, 30)}-${k}`).filter((x, i, a) => a.indexOf(x) === i);
        for (const it of items) entries.push({ date: addDays("2026-01-01", d), value: { coding: [{ system: APP, code: it }] } });
      }
      custom.push({ code, valueType, entries });
    } else {
      const scale = r.int(0, 6);
      const entries: ObservationEntry<number>[] = [];
      for (let d = 0; d < days; d++) entries.push({ date: addDays("2026-01-01", d), value: fromDecimalParts(r.int(-999999999, 999999999), scale) });
      custom.push({ code, valueType, unit: "mg", entries });
    }
  }
  return normalize({ bleeding: [{ date: "2026-01-01", value: "light" }], custom });
}

/** A tiny change of a valid model: one value set to an out-of-range or wrong-typed value. */
export function corrupt(m: CycleLog, seed: number): any {
  const r = rng(seed);
  const x: any = structuredClone(m);
  const span = datedSpan(m);
  const start = span?.start ?? "2026-01-01";
  const days = span?.days ?? 10;
  const date = addDays(start, r.int(0, Math.max(0, days - 1)));
  const bads: (() => void)[] = [
    () => (x.bleeding = [{ date, value: r.pick(["gushing", 3, true, "", null]) }]),
    () => (x.pain = [{ date, value: r.pick([11, -1, 2.5, "3", null]) }]),
    () => (x.sleep = [{ date, value: r.pick([1441, -5, 30.5, null]) }]),
    () => (x.mood = [{ date, value: r.pick(["great", 7, { coding: [{ system: "urn:x", code: "" }] }, { coding: [{ system: "", code: "x" }] }, { coding: [{ system: SYS.sct, code: "260385000" }] }]) }]),
    () => (x.symptoms = [{ date, value: r.pick(["25064002", {}, { coding: [] }, { coding: [{ system: SYS.sct, code: "431416002" }] }, { coding: [{ system: "codes", code: "x" }] }, { coding: [{ system: "urn:x", code: "a  b" }] }, { coding: [{ system: "urn:x", code: "a\nb" }] }]) }]),
    () => (x.medications = [{ date, code: "ibuprofen", status: r.pick(["maybe", null, 1]) }]),
    () => (x.bbt = { unit: r.pick(["Cel", "K"]), entries: [{ date, value: r.pick([33, 43, 36.505]) }], ...(r.chance(0.3) ? { time: "06:00" } : {}) }),
    () => {
      const k = r.pick(["bleeding", "pain", "symptoms", "medications", "mood", "sleep"]);
      const dt = r.pick([`${date}T6:00+00:00`, `${date}T24:00+00:00`, `${date}T07:60+00:00`, `${date}T07:00:60+00:00`, `${date}T07:00`, `${date}T07:00-00:00`, `${date}T07:00+15:00`, `${date}T07:00+05:20`, "2026-02-30", 700]);
      x[k] = [...(x[k] ?? []), k === "medications" ? { date: dt, code: "ibuprofen", status: "taken" } : { date: dt, value: k === "bleeding" ? "light" : k === "pain" ? 3 : k === "sleep" ? 400 : k === "mood" ? "pleasant" : "headache" }];
    },
    () => (x.answers = [...(x.answers ?? []), { date: r.pick([`${date}T7:00+00:00`, `${date}T07:00`, "1999-12-31"]), question: "age-at-menarche", value: 12 }]),
    () => (x.procedures = [...(x.procedures ?? []), { date: r.pick(["2019T07:00+00:00", "2019-05T07:00+00:00", "1899", "2026-13", "2151", 20260101]), code: "hysterectomy" }]),
    () => (x.intervals = [...(x.intervals ?? []), { kind: r.pick(["ring", "bogus", "lactating"]), start: r.pick(["2026-01-10", "1999-12-31", date]), end: r.pick(["2026-01-01", "2100-01-01", date]) }]),
    () => (x.volume = [...(x.volume ?? []), { date, value: r.pick([501, -1, 2.5, "10"]) }]),
    () => (x.skinTemp = { kind: r.pick(["deviation", "relative"]), unit: r.pick(["Cel", "K"]), entries: [{ date, value: r.pick([6, -6, 0.125, 0.1]) }] }),
    () => (x.source = r.pick([{ name: "" }, { name: "x".repeat(65) }, { name: "App", version: "v".repeat(33) }, { name: "App", build: "1" }, "App", { version: "1" }])),
    () => (x.exportedAt = r.pick(["2026-02-30T12:00+00:00", "2026-01-01", "2026-01-01T12:00-00:00", "2026-01-01T12:00"])),
    () => (x.conditions = [...(x.conditions ?? []), r.pick([{ code: "uterine-fibroids", status: "confirmed" }, { code: "uterine-fibroids", onset: "2199" }, { code: "headache" }, { code: "uterine-fibroids", onset: "1899-01" }, { code: "uterine-fibroids", severity: "mild" }])]),
    () => (x.reduced = r.pick(["yes", 1, [], {}])),
    () => (x.custom = [...(x.custom ?? []), r.pick([
      { code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [], entries: [] },
      { code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }], entries: [{ date, components: [] }] },
      { code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "mg" }], entries: [{ date, components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: true }] }] },
      { code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "coded" }, { code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "boolean" }], entries: [{ date, components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: true }] }] },
      { code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "components" }], entries: [{ date, components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: 1 }] }] },
      { code: { coding: [{ system: SYS.loinc, code: "85354-9" }] }, valueType: "components", components: [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, valueType: "quantity", unit: "kPa" }], entries: [{ date, components: [{ code: { coding: [{ system: SYS.loinc, code: "8480-6" }] }, value: 16 }] }] },
      { code: { coding: [{ system: SYS.loinc, code: "85354-9" }] }, valueType: "quantity", unit: "mm[Hg]", entries: [{ date, value: 120 }] },
      { code: { coding: [{ system: SYS.loinc, code: "8867-4" }] }, valueType: "quantity", unit: "{beats}/min", entries: [{ date, value: 60 }] },
      { code: { coding: [{ system: SYS.loinc, code: "29463-7" }] }, valueType: "components", components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, valueType: "quantity", unit: "stone" }], entries: [{ date, components: [{ code: { coding: [{ system: "urn:x", code: "a" }] }, value: 11 }] }] },
      { code: { coding: [{ system: "urn:x", code: "r" }] }, valueType: "components", components: Array.from({ length: 17 }, (_, j) => ({ code: { coding: [{ system: "urn:x", code: `c${j}` }] }, valueType: "boolean" })), entries: [{ date, components: [{ code: { coding: [{ system: "urn:x", code: "c0" }] }, value: true }] }] },
    ])]),
    () => (x.answers = [...(x.answers ?? []), r.pick([{ date, question: "missed-periods-3-months", value: 4 }, { date, question: "favourite-colour", value: 1 }, { date, question: "period-in-last-year", value: "maybe" }, { date: "1999-12-31", question: "age-at-menarche", value: 12 }, { date, question: "age-at-menarche", value: "12" }])]),
    () => (x.custom = [...(x.custom ?? []), { code: r.pick([{ coding: [{ system: SYS.loinc, code: "8867-4" }] }, { coding: [{ system: SYS.loinc, code: "72514-3" }] }, { coding: [{ system: "urn:x", code: "ok" }] }]), valueType: r.pick(["quantity", "text"]), unit: r.pick(["mg", "m g", ""]), entries: [{ date, value: r.pick([1, 10 ** 9, 0.1234567]) }] }]),
    () => (x.symptoms = [...(x.symptoms ?? []), { date, value: { coding: [{ system: "urn:x", code: "dup", display: "A" }] } }, { date, value: { coding: [{ system: "urn:x", code: "dup", display: "B" }] } }]),
    () => (x.bleeding = [...(x.bleeding ?? []), { date: "2026-02-30", value: "light" }]),
    () => (x.bleeding = [...(x.bleeding ?? []), { date: addDays(start, MAX_DAYS + 1), value: "light" }]),
    () => (x.patient = r.pick([
      { family: " Rivera" }, { family: "x".repeat(65) }, { given: ["A", "B", "C", "D"] }, { given: "Sam" }, { birthDate: "1899" },
      { birthDate: "2151-01-01" }, { birthDate: "1994-13" }, { birthDate: "1994-02-30" }, { nickname: "S" }, [], "Sam", { family: "" },
    ])),
  ];
  r.pick(bads)();
  return x;
}
