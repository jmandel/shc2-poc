/**
 * codec-fixtures.ts — inputs for the codec tests and sizes.ts.
 *
 * `randomModel` and the invalid cases (`BAD`) are VERBATIM copies of the
 * generator and the rejection table in cycle-year.test.ts (which does not export
 * them). `copiesMatchSource()` checks the copies against that file's current text,
 * so the codec tests fail loudly if the originals change.
 * Everything below the copies is new: adversarial models for worst-case sizes.
 */
import {
  BLEEDING, BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, COVERAGE_SERIES, COVERAGE_STATUS, ENERGY, INTERVAL_KIND, LIMITS, MAX_DAYS,
  MED_STATUS, MOOD, MUCUS, OVULATION_TEST, PILL_LOG, PROCEDURE, QUESTIONS, QUESTION_NAMES, SEX, TEST_RESULT, addDays, answerNames, emptyModel,
  isCodedQuestion, normalize, canonTime, dayEntries, perDaySeries, type CycleYear,
} from "./model.ts";
import { rng } from "./sample.ts";

// ---- verbatim copy 1 (cycle-year.test.ts) ----
const ESC_SCT = ["34363003", "399939002", "57676002", "143661000119109"];
const RXN = "http://www.nlm.nih.gov/research/umls/rxnorm";

/** A random valid model exercising every field, general escapes, custom series and labels. */
function randomModel(seed: number, atLimits = false): CycleYear {
  const r = rng(seed);
  const days = atLimits ? r.pick([1, 3, 7]) : r.chance(0.15) ? r.pick([1, 2, MAX_DAYS]) : r.int(1, MAX_DAYS);
  const start = addDays("2000-01-01", r.int(0, 36000));
  const m = emptyModel(start, days);
  if (atLimits) m.patient = { family: "F" + "é".repeat(62) + "z", given: ["A", "B😀", '"Q\\'], birthDate: "1900-01-01" };
  else if (r.chance(0.3)) m.patient = r.pick([{ family: "Testperson" }, { given: ["Ana", "María"] }, { birthDate: "1990" }, { birthDate: "1990-07" }, { family: "Example", given: ["Sam"], birthDate: "1994-02-09" }]);
  const longSys = "urn:example:" + "s".repeat(LIMITS.systemMaxChars - 12);
  const weird = 'ü"\\|é 😀'; // non-ASCII, quote, backslash, pipe, space, astral
  const longCode = (i: number) => `${i}-${weird}-`.padEnd(LIMITS.codeMaxChars - 2, "x") + "z" + (i % 10);
  const appConcept = (i: number) => (atLimits ? `${r.chance(0.5) ? longSys : "https://app.invalid/cs"}|${longCode(i)}` : `https://app.invalid/cs|c${i}`);
  const anyConcept = () => r.pick([...ESC_SCT, `${RXN}|197805`, "http://loinc.org|LA27913-5", appConcept(r.int(0, 40))]);
  const dens = () => (atLimits ? 1 : r.chance(0.3) ? 0 : r.next());
  const d = { b: dens(), p: dens(), s: dens(), t: dens(), x: dens(), med: dens(), w: dens() };
  const unit = r.chance(0.5) ? "Cel" : "[degF]";
  if (d.t > 0) m.bbt = { unit, values: Array(days).fill(null) };
  const step = r.pick([1, 5, 10]);
  const setOf = (n: number, gen: () => string) => { const s = new Set<string>(); for (let k = 0; k < n * 2 && s.size < n; k++) s.add(gen()); return [...s]; };
  for (let i = 0; i < days; i++) {
    if (r.chance(d.b)) m.bleeding[i] = r.pick(BLEEDING);
    if (r.chance(d.p)) m.pain[i] = r.int(0, 10);
    if (r.chance(d.s)) m.symptoms[i] = setOf(atLimits ? 64 : r.int(1, 5), () => (r.chance(0.7) ? r.pick(BUILTIN_SYMPTOMS).id : anyConcept()));
    if (m.bbt && r.chance(d.t)) m.bbt.values[i] = Math.round((unit === "Cel" ? r.int(3500, 3800) : r.int(9500, 10000)) / step) * step;
    const coded = <T extends string>(levels: readonly T[]) => (r.chance(0.85) ? r.pick(levels) : anyConcept());
    if (r.chance(d.x)) m.mucus[i] = coded(MUCUS);
    if (r.chance(d.x)) m.ovulationTest[i] = coded(OVULATION_TEST);
    if (r.chance(d.x / 4)) m.progesteroneTest[i] = coded(TEST_RESULT);
    if (r.chance(d.x / 4)) m.pregnancyTest[i] = coded(TEST_RESULT);
    if (r.chance(d.w)) m.sex[i] = coded(SEX);
    if (r.chance(d.w)) m.mood[i] = coded(MOOD);
    if (r.chance(d.w)) m.energy[i] = coded(ENERGY);
    if (r.chance(d.w)) m.sleep[i] = r.int(0, 1440);
    if (r.chance(d.med)) m.pill[i] = r.pick(PILL_LOG);
    if (r.chance(d.med)) m.medications[i] = setOf(atLimits ? 64 : r.int(1, 3), () => (r.chance(0.6) ? r.pick(BUILTIN_MEDICATIONS).id : r.chance(0.5) ? `${RXN}|${r.pick(["197805", "849574", "313161"])}` : anyConcept()))
      .map((code) => ({ code, status: r.pick(MED_STATUS) }));
  }
  const nCustom = atLimits ? LIMITS.maxCustomSeries : r.int(0, 6);
  for (let c = 0; c < nCustom; c++) {
    const code = r.chance(0.3) && !atLimits ? r.pick(["http://loinc.org|41950-7", "http://loinc.org|93831-6", "25064002"]) + "" : appConcept(1000 + c);
    if (m.custom.some((x) => x.code === code)) continue;
    const shape = r.pick(["boolean", "coded", "quantity"] as const);
    const fill = atLimits ? 1 : r.next();
    if (shape === "boolean") m.custom.push({ code, shape, values: Array.from({ length: days }, () => (r.chance(fill) ? r.chance(0.5) : null)) });
    else if (shape === "coded") m.custom.push({ code, shape, values: Array.from({ length: days }, () => (r.chance(fill) ? setOf(atLimits ? 64 : r.int(1, 3), anyConcept) : [])) });
    else {
      const scale = r.int(0, LIMITS.quantityMaxScale);
      m.custom.push({ code, shape, unit: r.pick(["mg", "/min", "{steps}", "Cel", "kg", "10*3/uL"]), scale,
        values: Array.from({ length: days }, () => (r.chance(fill) ? (atLimits ? r.pick([LIMITS.quantityLimit * 10 ** scale - 1, 1 - LIMITS.quantityLimit * 10 ** scale, 0, 1, -1]) : r.int(-100000, 100000)) : null)) });
    }
  }
  for (let k = r.int(0, atLimits ? 20 : 4); k > 0; k--) {
    const a = r.int(0, days - 1), b = r.int(a, days - 1);
    const iv = r.chance(0.6) ? { kind: r.pick(INTERVAL_KIND), start: a, end: b } : { code: "http://loinc.org|8659-5", value: r.pick(["http://loinc.org|LA27913-5", "http://loinc.org|LA27905-1", appConcept(2000 + k)]), start: a, end: b };
    const same = (x: any) => ("kind" in x && "kind" in iv ? x.kind === iv.kind : "code" in x && "code" in iv ? x.value === iv.value : false);
    if (!m.intervals.some((x) => same(x) && x.start <= b && a <= x.end)) m.intervals.push(iv as any);
  }
  for (let k = r.int(0, atLimits ? 20 : 3); k > 0; k--) {
    const y = r.int(1950, +start.slice(0, 4) - 1);
    const date = r.chance(0.5) ? addDays(start, r.int(0, days - 1)) : r.pick([`${y}`, `${y}-0${r.int(1, 9)}`, `${y}-1${r.int(0, 2)}-1${r.int(0, 9)}`]);
    const p = r.chance(0.6) ? { kind: r.pick(PROCEDURE), date } : { code: r.pick(["176837007", appConcept(3000 + k)]), date };
    if (!m.procedures.some((x) => JSON.stringify(x) === JSON.stringify(p))) m.procedures.push(p as any);
  }
  // source, conditions, coverage, answers, volume, wearable temperature
  if (atLimits || r.chance(0.3)) m.source = { name: atLimits ? ("App " + weird).padEnd(64, "x") : "App", ...(atLimits || r.chance(0.5) ? { version: atLimits ? "v".repeat(32) : "1.0" } : {}) };
  const conds = new Set<string>();
  for (let k = atLimits ? 18 : r.int(0, 4); k > 0; k--) conds.add(r.chance(0.7) ? r.pick(BUILTIN_CONDITIONS).id : r.pick([...ESC_SCT, appConcept(4000 + k)]));
  m.conditions = [...conds].map((code) => ({ code, ...(r.chance(0.6) ? { status: r.pick(["active", "resolved"] as const) } : {}), ...(r.chance(0.5) ? { onset: r.pick(["1999", "1990-04", "1985-12-31"]) } : {}) }));
  for (let k = atLimits ? 30 : r.int(0, 4); k > 0; k--) {
    const series = r.chance(0.8) ? r.pick(COVERAGE_SERIES) : r.pick([...m.custom.map((c) => c.code), appConcept(5000)]);
    const a = r.int(0, days - 1), b = r.int(a, days - 1);
    if (!m.coverage.some((c) => c.series === series && c.start <= b && a <= c.end)) m.coverage.push({ series, start: a, end: b, status: r.pick(COVERAGE_STATUS) });
  }
  for (let k = atLimits ? 30 : r.int(0, 3); k > 0; k--) {
    const question = r.pick(QUESTION_NAMES), day = r.int(0, days - 1);
    if (m.answers.some((x) => x.question === question && x.day === day)) continue;
    const range = (QUESTIONS[question] as any).range;
    const value = isCodedQuestion(question) ? (r.chance(0.85) ? r.pick(answerNames(question)) : appConcept(6000 + k)) : r.int(range[0], range[1]);
    m.answers.push({ question, day, value });
  }
  if (r.chance(d.b)) m.volume = Array.from({ length: days }, () => (r.chance(0.3) ? r.int(0, 500) : null));
  if (atLimits || r.chance(0.2)) m.reduced = atLimits || r.chance(0.5);
  // a series of readings with components: blood pressure, or an app's own reading with every component shape
  if (atLimits || r.chance(0.3)) {
    const bp = !atLimits && r.chance(0.5);
    const comps: any[] = bp
      ? [{ code: "http://loinc.org|8480-6", shape: "quantity", unit: "mm[Hg]", scale: 0 }, { code: "http://loinc.org|8462-4", shape: "quantity", unit: "mm[Hg]", scale: 0 }]
      : Array.from({ length: atLimits ? LIMITS.maxComponents : r.int(1, 4) }, (_, j) => (j % 3 === 0 ? { code: appConcept(7000 + j), shape: "quantity", unit: "mg", scale: r.int(0, 2) } : j % 3 === 1 ? { code: appConcept(7000 + j), shape: "boolean" } : { code: appConcept(7000 + j), shape: "coded" }));
    const value = (k: any) => (k.shape === "boolean" ? r.chance(0.5) : k.shape === "coded" ? anyConcept() : bp ? r.int(60, 160) : r.int(-100000, 100000));
    const fill = atLimits ? 1 : r.next();
    if (m.custom.length >= LIMITS.maxCustomSeries) m.custom.pop();
    m.custom.push({ code: bp ? "http://loinc.org|85354-9" : appConcept(7100), shape: "components", components: comps,
      values: Array.from({ length: days }, () => (r.chance(fill) ? comps.map((k) => (r.chance(0.85) ? value(k) : null)) : null)) } as any);
  }
  if (r.chance(d.t)) {
    const kind = r.pick(["deviation", "absolute"] as const), unit = r.pick(["Cel", "[degF]"] as const);
    const range = { deviation: { Cel: [-500, 500], "[degF]": [-900, 900] }, absolute: { Cel: [2500, 4000], "[degF]": [7700, 10400] } }[kind][unit];
    m.skinTemp = { kind, unit, values: Array.from({ length: days }, () => (r.chance(0.7) ? r.int(range[0], range[1]) : null)) };
  }
  addTimes(m, seed, atLimits);
  // labels for a random share of the escapes (all of them at limits), with tricky characters
  const labels: Record<string, string> = {};
  const norm = normalize(m);
  const esc = new Set<string>();
  const items = (slots: unknown[]) => slots.flatMap((x) => dayEntries(x, true).map((e) => e.value));
  for (const x of [...items(norm.symptoms), ...items(norm.medications).map((e) => e.code), ...norm.custom.flatMap((c) => [c.code, ...(c.shape === "coded" ? items(c.values) : [])]),
    ...norm.conditions.map((c) => c.code)]) esc.add(x);
  for (const k of esc) {
    if (BUILTIN_SYMPTOMS.some((e) => e.id === k) || BUILTIN_CONDITIONS.some((e) => e.id === k) || /^\d+$/.test(k) || /^(http:\/\/loinc\.org|http:\/\/www\.nlm\.nih\.gov)/.test(k)) continue; // built-ins and standard codes carry no label
    if (Object.keys(labels).length >= LIMITS.maxLabels) break;
    if (atLimits || r.chance(0.3)) labels[k] = atLimits ? (`Label ${weird} ` + k).slice(0, LIMITS.labelMaxChars - 1) + "." : `Label for ${k.slice(-6)}`;
  }
  m.labels = labels;
  m.symptoms = m.symptoms.map((s) => [...s].reverse());
  m.intervals.reverse();
  m.custom.reverse();
  return m;
}

/**
 * Times of day and several entries a day for a random model, from their own generator (so the rest of
 * the model does not depend on them): per series none, one time, habitual times (minute or 5-, 15- or
 * 60-minute grid), uniform times or seconds; one or two offsets (a DST change) or arbitrary ones; some
 * days with a repeat of an entry at another time; times on answers and in-window procedures.
 */
function addTimes(m: CycleYear, seed: number, atLimits: boolean) {
  const r = rng(seed * 7919 + 17);
  if (!atLimits && r.chance(0.6)) return; // times or repeats on 40% of cards
  const pad = (x: number) => String(x).padStart(2, "0");
  const offs = ["-05:00", "-04:00", "+00:00", "+05:30", "+05:45", "+14:00", "-12:00", "-09:30", "+12:45"];
  const offMode = atLimits ? 2 : r.int(0, 2), o1 = r.pick(offs), o2 = r.pick(offs), cut = r.int(0, m.days);
  const off = (d: number) => (offMode === 0 ? o1 : offMode === 1 ? (d < cut ? o1 : o2) : r.pick(offs));
  const tod = (min: number, sec: number, d: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}${sec || r.chance(0.05) ? ":" + pad(sec) : ""}${off(d)}`;
  for (const sr of perDaySeries(m)) {
    if (!atLimits && r.chance(0.5)) continue;
    // 0 one time, 1 habitual, 2 uniform, 3 uniform, 4 habitual with seconds; the costly ones (2-4) are sparse so most cards still fit
    const mode = atLimits ? r.int(2, 4) : r.pick([0, 0, 1, 1, 1, 2, 3, 4]), mean = r.int(0, 1439), grid = r.pick([1, 1, 5, 15, 60]);
    const fill = mode >= 2 ? r.pick([0.05, 0.2]) : r.pick([1, 1, 0.5, 0.1]);
    const repeat = atLimits ? 0.5 : r.pick([0, 0, 0.05, 0.3]);
    const time = (d: number) => {
      const min = mode === 0 ? mean : mode === 1 || mode === 4 ? Math.min(1439, Math.max(0, Math.round((mean + (r.next() - 0.5) * 120) / grid) * grid)) : r.int(0, 1439);
      return tod(min, mode === 4 || (atLimits && r.chance(0.5)) ? r.int(0, 59) : 0, d);
    };
    sr.slots.forEach((slot, d) => {
      const es = dayEntries(slot, sr.set).filter((e) => !(Array.isArray(e.value) && !sr.set && e.value.every((v: unknown) => v == null))); // a reading records something
      if (!es.length || (atLimits && d > 0)) return; // at limits: the first day of each series (the cards are already near full)
      const out: { value: any; time: string | null }[] = es.map((e, i) => ({ value: e.value, time: (atLimits ? i < 1 : r.chance(fill)) ? time(d) : null }));
      // a repeat of one of the day's entries at another time (never two identical entries)
      if (r.chance(repeat)) {
        const e = r.pick(out), t = time(d);
        // a reading is identified by its time alone
        if (!out.some((x) => x.time != null && canonTime(x.time) === canonTime(t) && (JSON.stringify(x.value) === JSON.stringify(e.value) || (!sr.set && Array.isArray(e.value))))) out.push({ value: e.value, time: t });
      }
      if (out.every((x) => x.time == null)) return;
      sr.slots[d] = out.map((x) => (x.time == null ? { value: x.value } : { value: x.value, time: x.time }));
    });
  }
  for (const a of m.answers) if (atLimits || r.chance(0.5)) a.time = tod(r.int(0, 1439), r.chance(0.2) ? r.int(1, 59) : 0, a.day);
  for (const p of m.procedures) if (p.date.length === 10 && p.date >= m.start && (atLimits || r.chance(0.5))) p.time = tod(r.int(0, 1439), 0, 0);
}

// ---- end of verbatim copy 1 ----

export { randomModel };

/** The invalid-model table of cycle-year.test.ts: [name, mutate(base), path, message]. */
export function badCases(): { base: () => CycleYear; bad: [string, (m: any) => void, string, RegExp][] } {
// ---- verbatim copy 2 (cycle-year.test.ts) ----
  const base = () => { const m = emptyModel("2026-01-01", 10); m.bleeding[0] = "light"; return m; };
  const bad: [string, (m: any) => void, string, RegExp][] = [
    ["bad date", (m) => { m.start = "2026-02-30"; }, "start", /calendar date/],
    ["days 0", (m) => { m.days = 0; }, "days", /1\.\.400/],
    ["days > max", (m) => { m.days = MAX_DAYS + 1; }, "days", /1\.\.400/],
    ["bleeding value", (m) => { m.bleeding[0] = "gushing"; }, "bleeding[0]", /day 0, 2026-01-01/],
    ["pain 11", (m) => { m.pain[1] = 11; }, "pain[1]", /0\.\.10.*custom quantity/],
    ["pain 2.5", (m) => { m.pain[1] = 2.5; }, "pain[1]", /integer/],
    ["bad SCTID check digit", (m) => { m.symptoms[2] = ["431416002"]; }, "symptoms[2][0]", /Verhoeff.*2026-01-03/],
    ["description id, not a concept", (m) => { m.symptoms[2] = ["2154741012"]; }, "symptoms[2][0]", /partition/],
    ["duplicate symptom", (m) => { m.symptoms[2] = ["25064002", "http://snomed.info/sct|25064002"]; }, "symptoms[2][1]", /duplicate/],
    ["concept without system", (m) => { m.symptoms[2] = ["headache"]; }, "symptoms[2][0]", /neither a SNOMED CT id nor/],
    ["relative system", (m) => { m.symptoms[2] = ["codes|x"]; }, "symptoms[2][0]", /absolute URI/],
    ["code too long", (m) => { m.symptoms[2] = ["urn:x|" + "a".repeat(LIMITS.codeMaxChars + 1)]; }, "symptoms[2][0]", /limit 128/],
    ["code with control char", (m) => { m.symptoms[2] = ["urn:x|a\nb"]; }, "symptoms[2][0]", /control/],
    ["code with double space", (m) => { m.symptoms[2] = ["urn:x|a  b"]; }, "symptoms[2][0]", /whitespace/],
    ["bbt out of range", (m) => { m.bbt = { unit: "Cel", values: [4500] }; }, "bbt.values[0]", /3400\.\.4200/],
    ["bbt with a time field", (m) => { m.bbt = { unit: "Cel", time: "06:30", values: [3650] }; }, "bbt.time", /not carried|unknown|not a field/],
    ["time without an offset", (m) => { m.pain[1] = [{ value: 3, time: "07:00" }]; }, "pain[1][0].time", /UTC offset/],
    ["time with offset -00:00", (m) => { m.pain[1] = [{ value: 3, time: "07:00-00:00" }]; }, "pain[1][0].time", /not -00:00/],
    ["time offset not on a quarter hour", (m) => { m.pain[1] = [{ value: 3, time: "07:00+05:20" }]; }, "pain[1][0].time", /00\/15\/30\/45/],
    ["an entry's value out of range", (m) => { m.pain[1] = [{ value: 11, time: "07:00+00:00" }]; }, "pain[1][0].value", /0\.\.10/],
    ["an entry without a value", (m) => { m.pain[1] = [{ value: 3 }, { time: "07:00+00:00" }]; }, "pain[1][1]", /must be an entry/],
    ["an entry with another field", (m) => { m.pain[1] = [{ value: 3, note: "x" }]; }, "pain[1][0].note", /unknown field/],
    ["two identical timed entries", (m) => { m.pain[1] = [{ value: 3, time: "07:00-05:00" }, { value: 3, time: "07:00-05:00" }]; }, "pain[1]", /identical/],
    ["the same symptom twice without a time", (m) => { m.symptoms[1] = [{ value: "25064002", time: "09:00-05:00" }, { value: "25064002" }, { value: "http://snomed.info/sct|25064002" }]; }, "symptoms[1]", /identical/],
    ["the same medication twice at one time", (m) => { m.medications[1] = [{ value: { code: "38268001", status: "taken" }, time: "09:00-05:00" }, { value: { code: "38268001", status: "not-taken" }, time: "09:00-05:00" }]; }, "medications[1]", /identical/],
    ["two bleeding entries without a time", (m) => { m.bleeding[1] = [{ value: "light" }, { value: "heavy" }]; }, "bleeding[1][1]", /without a time/],
    ["two bleeding entries at one time", (m) => { m.bleeding[1] = [{ value: "light", time: "09:00-05:00" }, { value: "heavy", time: "09:00-05:00" }]; }, "bleeding[1][1]", /same time/],
    ["a timed bleeding entry contradicting the untimed one", (m) => { m.bleeding[1] = [{ value: "no-bleeding" }, { value: "light", time: "20:00-05:00" }]; }, "bleeding[1][1]", /contradicts/],
    ["one component code with two units on the card", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 0 }], values: [[1]] }, { code: "urn:x|s", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "g", scale: 0 }], values: [[1]] }]; }, "custom[1].components[0]", /one shape and unit/],
    ["two readings without a time", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 0 }], values: [[{ value: [1] }, { value: [2] }]] }]; }, "custom[0].values[0]", /identified by its time/],
    ["a reading entry with no component", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }], values: [[{ value: [null], time: "07:00+00:00" }]] }]; }, "custom[0].values[0][0].value", /records no component/],
    ["procedure time before the window", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2019-05-01", time: "07:00+00:00" }]; }, "procedures[0].time", /inside the window/],
    ["answer time malformed", (m) => { m.answers = [{ question: "periods-per-year", day: 0, value: 12, time: "7:00+00:00" }]; }, "answers[0].time", /not a time of day/],
    ["sleep > 24 h", (m) => { m.sleep[3] = 1441; }, "sleep[3]", /0\.\.1440/],
    ["mood not a level or concept", (m) => { m.mood[3] = "great"; }, "mood[3]", /neither a level/],
    ["pill value", (m) => { m.pill[3] = "late"; }, "pill[3]", /taken, missed/],
    ["med status", (m) => { m.medications[3] = [{ code: "38268001", status: "maybe" }]; }, "medications[3][0]", /status/],
    ["series too long", (m) => { m.pain = Array(11).fill(null); }, "pain", /11 entries/],
    ["interval outside window", (m) => { m.intervals = [{ kind: "pregnant", start: 5, end: 10 }]; }, "intervals[0]", /≤ 9/],
    ["interval with a per-day built-in code", (m) => { m.intervals = [{ code: "http://loinc.org|72514-3", value: "urn:x|y", start: 0, end: 1 }]; }, "intervals[0].code", /per-day series code/],
    ["duplicate procedure", (m) => { m.procedures = [{ kind: "iud-insertion", date: "2026-01-02" }, { code: "65200003", date: "2026-01-02" }]; }, "procedures[1]", /twice/],
    ["procedure partial date overlapping the window", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2026" }]; }, "procedures[0].date", /needs a full date/],
    ["procedure after the window", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2026-02-01" }]; }, "procedures[0].date", /after the window/],
    ["procedure date not a date", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2021-13" }]; }, "procedures[0].date", /FHIR date/],
    ["volume over 500 mL", (m) => { m.volume[0] = 501; }, "volume[0]", /0\.\.500/],
    ["skin temperature outside range", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", values: [600] }; }, "skinTemp.values[0]", /-500\.\.500/],
    ["skin temperature kind", (m) => { m.skinTemp = { kind: "relative", unit: "Cel", values: [10] }; }, "skinTemp.kind", /deviation or absolute/],
    ["condition status", (m) => { m.conditions = [{ code: "95315005", status: "confirmed" }]; }, "conditions[0].status", /active or resolved/],
    ["condition onset after the window", (m) => { m.conditions = [{ code: "95315005", onset: "2027" }]; }, "conditions[0].onset", /after the window/],
    ["duplicate condition", (m) => { m.conditions = [{ code: "95315005" }, { code: "http://snomed.info/sct|95315005" }]; }, "conditions[1].code", /duplicate/],
    ["coverage overlap", (m) => { m.coverage = [{ series: "bleeding", start: 0, end: 5, status: "complete" }, { series: "bleeding", start: 5, end: 9, status: "unsure" }]; }, "coverage[1]", /overlaps/],
    ["coverage series", (m) => { m.coverage = [{ series: "flow", start: 0, end: 5, status: "complete" }]; }, "coverage[0].series", /custom series code/],
    ["coverage status", (m) => { m.coverage = [{ series: "bleeding", start: 0, end: 5, status: "partial" }]; }, "coverage[0].status", /complete, incomplete, unsure/],
    ["answer value out of range", (m) => { m.answers = [{ question: "missed-periods-3-months", day: 0, value: 4 }]; }, "answers[0].value", /0\.\.3/],
    ["answer to an unknown question", (m) => { m.answers = [{ question: "favourite-colour", day: 0, value: 1 }]; }, "answers[0].question", /not one of/],
    ["coded answer not an answer", (m) => { m.answers = [{ question: "period-in-last-year", day: 0, value: "maybe" }]; }, "answers[0].value", /neither an answer/],
    ["source name too long", (m) => { m.source = { name: "x".repeat(65) }; }, "source.name", /limit 64/],
    ["custom uses a built-in code", (m) => { m.custom = [{ code: "http://loinc.org|72514-3", shape: "quantity", unit: "{score}", scale: 0, values: [3] }]; }, "custom[0].code", /built-in series/],
    ["heart rate in a unit its R4 profile does not allow", (m) => { m.custom = [{ code: "http://loinc.org|8867-4", shape: "quantity", unit: "{beats}/min", scale: 0, values: [60] }]; }, "custom[0].unit", /heartrate profile/],
    ["blood pressure in the wrong unit", (m) => { m.custom = [{ code: "http://loinc.org|85354-9", shape: "components", components: [{ code: "http://loinc.org|8480-6", shape: "quantity", unit: "kPa", scale: 0 }], values: [[16]] }]; }, "custom[0].components[0].unit", /mm\[Hg\]/],
    ["component reading with the wrong number of entries", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }, { code: "urn:x|b", shape: "quantity", unit: "mg", scale: 0 }], values: [[true]] }]; }, "custom[0].values[0]", /one entry per component/],
    ["two components with one code", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }, { code: "urn:x|a", shape: "coded" }], values: [[true, null]] }]; }, "custom[0].components[1].code", /already uses/],
    ["component value of the wrong shape", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }], values: [[1]] }]; }, "custom[0].values[0][0]", /true, false or null/],
    ["reduced not a boolean", (m) => { m.reduced = "yes"; }, "reduced", /true, false or null/],
    ["two custom series, same code", (m) => { m.custom = [{ code: "urn:x|a", shape: "boolean", values: [true] }, { code: "urn:x|a", shape: "boolean", values: [false] }]; }, "custom[1].code", /one series per code/],
    ["custom shape", (m) => { m.custom = [{ code: "urn:x|a", shape: "text", values: ["hi"] }]; }, "custom[0].shape", /boolean, coded, quantity or components/],
    ["quantity too big", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 0, values: [10 ** 9] }]; }, "custom[0].values[0]", /1,000,000,000/],
    ["quantity too big for the schema", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 6, values: [10 ** 15] }]; }, "custom[0].values[0]", /1,000,000,000/],
    ["quantity scale", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 7, values: [1] }]; }, "custom[0].scale", /0\.\.6/],
    ["unit with space", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "m g", scale: 0, values: [1] }]; }, "custom[0].unit", /UCUM/],
    ["too many custom series", (m) => { m.custom = Array.from({ length: 33 }, (_, i) => ({ code: `urn:x|s${i}`, shape: "boolean", values: [true] })); }, "custom", /limit 32/],
    ["label on a built-in", (m) => { m.symptoms[0] = ["25064002"]; m.labels = { "25064002": "Headache" }; }, 'labels["25064002"]', /built-in/],
    ["label on a SNOMED escape", (m) => { m.symptoms[0] = ["399939002"]; m.labels = { "399939002": "Excess hair" }; }, 'labels["399939002"]', /well-known terminology/],
    ["patient extra field", (m) => { m.patient = { family: "X", mrn: "123" }; }, "patient.mrn", /not carried/],
    ["patient name too long", (m) => { m.patient = { family: "x".repeat(65) }; }, "patient.family", /limit 64/],
    ["too many given names", (m) => { m.patient = { given: ["a", "b", "c", "d"] }; }, "patient.given", /limit 3/],
    ["birth date not a date", (m) => { m.patient = { birthDate: "1990-02-30" }; }, "patient.birthDate", /FHIR date/],
    ["birth date after window start", (m) => { m.patient = { birthDate: "2027-01-01" }; }, "patient.birthDate", /window start/],
    ["label too long", (m) => { m.symptoms[0] = ["urn:x|a"]; m.labels = { "urn:x|a": "x".repeat(201) }; }, 'labels["urn:x|a"]', /limit 200/],
  ];
// ---- end of verbatim copy 2 ----
  return { base, bad };
}

export async function copiesMatchSource(): Promise<boolean> {
  const src = await Bun.file(new URL("./cycle-year.test.ts", import.meta.url)).text();
  const self = await Bun.file(new URL("./codec-fixtures.ts", import.meta.url)).text();
  const between = (s: string, a: string, b: string) => s.slice(s.indexOf(a) + a.length, s.indexOf(b));
  const c1 = between(self, "// ---- verbatim copy 1 (cycle-year.test.ts) ----\n", "// ---- end of verbatim copy 1 ----");
  const c2 = between(self, "// ---- verbatim copy 2 (cycle-year.test.ts) ----\n", "// ---- end of verbatim copy 2 ----");
  return src.includes(c1) && src.includes(c2);
}

/* ------------------------------------------------------------------ */
/* Adversarial models (no cycle structure, worst cases for the model)   */
/* ------------------------------------------------------------------ */

const APP = "https://adversary.invalid/cs";

/** Every day different, alternating extremes, no relation to any cycle. */
export function alternating(days = 365): CycleYear {
  const m = emptyModel("2026-01-01", days);
  for (let d = 0; d < days; d++) {
    m.bleeding[d] = d % 2 ? "heavy" : "no-bleeding";
    m.pain[d] = d % 2 ? 10 : 0;
    m.mood[d] = d % 2 ? "very-pleasant" : "very-unpleasant";
    m.sleep[d] = d % 2 ? 1440 : 0;
    m.symptoms[d] = d % 2 ? BUILTIN_SYMPTOMS.slice(0, 10).map((e) => e.id) : [];
  }
  m.bbt = { unit: "Cel", values: Array.from({ length: days }, (_, d) => (d % 2 ? 4200 : 3400)) };
  return normalize(m);
}

/** Uniformly random values in every built-in series (seeded). */
export function uniformNoise(seed: number, days = 365): CycleYear {
  const r = rng(seed);
  const m = emptyModel("2026-01-01", days);
  const opt = <T>(a: readonly T[]) => (r.chance(0.5) ? r.pick(a) : null);
  for (let d = 0; d < days; d++) {
    m.bleeding[d] = opt(BLEEDING);
    m.pain[d] = r.chance(0.5) ? r.int(0, 10) : null;
    m.mucus[d] = opt(MUCUS);
    m.ovulationTest[d] = opt(OVULATION_TEST);
    m.progesteroneTest[d] = opt(TEST_RESULT);
    m.pregnancyTest[d] = opt(TEST_RESULT);
    m.sex[d] = opt(SEX);
    m.mood[d] = opt(MOOD);
    m.energy[d] = opt(ENERGY);
    m.sleep[d] = r.chance(0.5) ? r.int(0, 1440) : null;
    m.pill[d] = opt(PILL_LOG);
    m.symptoms[d] = BUILTIN_SYMPTOMS.filter(() => r.chance(0.1)).map((e) => e.id);
    m.medications[d] = BUILTIN_MEDICATIONS.filter(() => r.chance(0.2)).map((e) => ({ code: e.id, status: r.pick(MED_STATUS) }));
  }
  m.bbt = { unit: "Cel", values: Array.from({ length: days }, () => (r.chance(0.5) ? r.int(3400, 4200) : null)) };
  return normalize(m);
}

/** 32 custom series of every shape, dense, random (the format's widest content). */
export function maxCustom(seed: number, days = 60): CycleYear {
  const r = rng(seed);
  const m = emptyModel("2026-01-01", days);
  m.bleeding[0] = "light";
  for (let c = 0; c < LIMITS.maxCustomSeries; c++) {
    const code = `${APP}|series-${c}`;
    const shape = (["boolean", "coded", "quantity"] as const)[c % 3];
    if (shape === "boolean") m.custom.push({ code, shape, values: Array.from({ length: days }, () => r.chance(0.5)) });
    else if (shape === "coded") m.custom.push({ code, shape, values: Array.from({ length: days }, () => Array.from({ length: r.int(0, 4) }, (_, k) => `${APP}|v${c}-${r.int(0, 30)}-${k}`).filter((x, i, a) => a.indexOf(x) === i)) });
    else m.custom.push({ code, shape, unit: "mg", scale: r.int(0, 6), values: Array.from({ length: days }, () => r.int(-999999999, 999999999)) });
  }
  return normalize(m);
}

/** A tiny change of a valid model: one value set to an out-of-range or wrong-typed value. */
export function corrupt(m: CycleYear, seed: number): any {
  const r = rng(seed);
  const x: any = structuredClone(m);
  const d = r.int(0, m.days - 1);
  const bads: (() => void)[] = [
    () => (x.bleeding[d] = r.pick(["gushing", 3, true, ""])),
    () => (x.pain[d] = r.pick([11, -1, 2.5, "3"])),
    () => (x.sleep[d] = r.pick([1441, -5, 30.5])),
    () => (x.mood[d] = r.pick(["great", 7, "urn:x|", "|x", "http://snomed.info/sct|260385009"])),
    () => (x.symptoms[d] = [r.pick(["431416002", "headache", "codes|x", "urn:x|a  b", "urn:x|a\nb"])]),
    () => (x.medications[d] = [{ code: "38268001", status: r.pick(["maybe", null, 1]) }]),
    () => (x.bbt = { unit: r.pick(["Cel", "K"]), values: [r.pick([3300, 4300, 3650.5])], ...(r.chance(0.3) ? { time: "06:00" } : {}) }),
    // entries: malformed times, values, fields and spellings; identical entries; bleeding contradictions; times outside the window
    () => {
      const k = r.pick(["bleeding", "pain", "symptoms", "medications", "mood", "sleep"]);
      const t = r.pick(["6:00+00:00", "24:00+00:00", "07:60+00:00", "07:00:60+00:00", "07:00", "07:00-00:00", "07:00+15:00", "07:00+05:20", "07:00Z", 700, "07:00+00:00", "07:00:00+00:00", null]);
      const v = k === "bleeding" ? r.pick(["light", "no-bleeding", "gushing"]) : k === "pain" ? r.pick([3, 11, "3"]) : k === "sleep" ? r.pick([400, 1441])
        : k === "mood" ? r.pick(["pleasant", "great"]) : k === "medications" ? r.pick([{ code: "38268001", status: "taken" }, { code: "38268001" }, "38268001"]) : r.pick(["25064002", "headache", 5]);
      const e = (vv: unknown, tt: unknown) => (tt === null ? { value: vv } : { value: vv, time: tt });
      const day = r.pick([[e(v, t)], [e(v, t), e(v, t)], [e(v, null), e(v, "08:00+00:00")], [e(v, t), { time: "08:00+00:00" }], [e(v, t), { value: v, note: 1 }], [e(v, t), v], [e("no-bleeding", null), e("light", "08:00+00:00")]]);
      (x as any)[k] = Object.assign([...((x as any)[k] ?? [])], { [r.chance(0.2) ? m.days : d]: day });
    },
    () => (x.answers = [...x.answers, { question: "age-at-menarche", day: 0, value: 12, time: r.pick(["7:00+00:00", "07:00", 7, "07:00:00+00:00"]) }]),
    () => (x.procedures = [...x.procedures, { kind: "hysterectomy", date: r.pick(["2019", "2019-05-01", m.start]), time: r.pick(["07:00+00:00", "7:00"]) }]),
    () => (x.intervals = [...x.intervals, { kind: r.pick(["ring", "bogus"]), start: r.int(-1, m.days), end: r.int(-1, m.days + 1) }]),
    () => (x.procedures = [...x.procedures, { kind: "iud-insertion", date: r.pick(["1899", "2026-13", "2026", addDays(m.start, m.days), 20260101]) }]),
    () => (x.volume = Object.assign([...x.volume], { [d]: r.pick([501, -1, 2.5, "10"]) })),
    () => (x.skinTemp = { kind: r.pick(["deviation", "relative"]), unit: r.pick(["Cel", "K"]), values: [r.pick([600, -600, 12.5, 10])] }),
    () => (x.source = r.pick([{ name: "" }, { name: "x".repeat(65) }, { name: "App", version: "v".repeat(33) }, { name: "App", build: "1" }, "App", { version: "1" }])),
    () => (x.conditions = [...x.conditions, r.pick([{ code: "95315005", status: "confirmed" }, { code: "95315005", onset: "2199" }, { code: "headache" }, { code: "95315005", onset: "1899-01" }, { code: "95315005", severity: "mild" }])]),
    () => (x.coverage = [...x.coverage, r.pick([{ series: "flow", start: 0, end: 0, status: "complete" }, { series: "bleeding", start: 0, end: m.days, status: "complete" }, { series: "bleeding", start: 0, end: 0, status: "partial" }, { series: "bleeding", start: 0, end: 0 }])]),
    () => (x.reduced = r.pick(["yes", 1, [], {}])),
    () => (x.custom = [...x.custom, r.pick([
      { code: "urn:x|r", shape: "components", components: [], values: [] },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }], values: [[true, false]] },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 0 }], values: [[true]] },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "coded" }, { code: "urn:x|a", shape: "boolean" }], values: [["urn:x|v", true]] },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "components" }], values: [[1]] },
      { code: "http://loinc.org|85354-9", shape: "components", components: [{ code: "http://loinc.org|8480-6", shape: "quantity", unit: "kPa", scale: 0 }], values: [[16]] },
      { code: "http://loinc.org|85354-9", shape: "quantity", unit: "mm[Hg]", scale: 0, values: [120] },
      { code: "http://loinc.org|8867-4", shape: "quantity", unit: "{beats}/min", scale: 0, values: [60] },
      { code: "http://loinc.org|29463-7", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "stone", scale: 0 }], values: [[11]] },
      { code: "urn:x|r", shape: "components", components: Array.from({ length: 17 }, (_, j) => ({ code: `urn:x|c${j}`, shape: "boolean" })), values: [[true]] },
    ])]),
    () => (x.answers = [...x.answers, r.pick([{ question: "missed-periods-3-months", day: 0, value: 4 }, { question: "favourite-colour", day: 0, value: 1 }, { question: "period-in-last-year", day: 0, value: "maybe" }, { question: "age-at-menarche", day: m.days, value: 12 }, { question: "age-at-menarche", day: 0, value: "12" }])]),
    () => (x.custom = [...x.custom, { code: r.pick(["http://loinc.org|8867-4", "http://loinc.org|72514-3", "urn:x|ok"]), shape: r.pick(["quantity", "text"]), unit: r.pick(["mg", "m g", ""]), scale: r.pick([0, 7, -1]), values: [r.pick([1, 2 ** 31, 0.5])] }]),
    () => (x.labels = { ...x.labels, [r.pick(["25064002", "http://loinc.org|8659-5", "urn:x|unused"])]: r.pick(["ok", " padded", "x".repeat(201)]) }),
    () => (x.start = r.pick(["2026-02-30", "1999-12-31", "2100-01-01", 20260101])),
    () => (x.days = r.pick([0, 401, 36.5])),
    () => (x.patient = r.pick([
      { family: " Rivera" }, { family: "x".repeat(65) }, { given: ["A", "B", "C", "D"] }, { given: "Sam" }, { birthDate: "1899" },
      { birthDate: "2099-01-01" }, { birthDate: "1994-13" }, { birthDate: "1994-02-30" }, { nickname: "S" }, [], "Sam", { family: "" },
      { family: "Rivera", given: ["Sam"], birthDate: "1994-02-09" }, { given: [] }, {},
    ])),
  ];
  r.pick(bads)();
  return x;
}
