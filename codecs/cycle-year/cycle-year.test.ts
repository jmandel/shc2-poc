import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  BLEEDING, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, ENERGY, INTERVAL_KIND, LIMITS, MAX_DAYS, MED_STATUS, MOOD, MUCUS, OBS, OVULATION_TEST,
  PILL_LOG, PROCEDURE, SEX, SYS, TEST_RESULT, addDays, canonTime, conceptKey, dayEntries, emptyModel, perDaySeries, errors, isConceptId, isDate, normalize, parseConcept, validate, validateJson,
  type CustomSeries, type CycleYear,
} from "./model.ts";
import { SUBJECT, SUBSETTED, KEY_ORDER, PROFILE_URL, fromBundle, profileNameOf, stringify, toBundle } from "./to-bundle.ts";
import { SAMPLES, coarsen, generate, rng, PERSONAS } from "./sample.ts";
import { BUILTIN_CONDITIONS, COVERAGE_SERIES, COVERAGE_STATUS, QUESTION_NAMES, QUESTIONS, isCodedQuestion, answerNames, R4_VITAL_SIGN_CODES } from "./model.ts";
import { CALENDAR_YEAR_ICS } from "./calendar-sample.ts";
import { goldenNow } from "./golden.ts";
import { checkBundle, loadDefs, DEFAULT_DEF_FILES } from "./r4-structure.ts";
import { entropyBits } from "./report.ts";
import { CROSS_FIELD_RULES, buildSchema } from "./make-schema.ts";
import { compile } from "./json-schema-lite.ts";

/** The JSON Schema as a checker of parsed model JSON. */
const schemaCheck = compile(buildSchema());
const viaJson = (m: unknown) => JSON.parse(JSON.stringify(m));

const roundTrip = (m: CycleYear) => fromBundle(JSON.parse(stringify(toBundle(m))));
const verified = JSON.parse(await Bun.file(`${import.meta.dir}/codes-verified.json`).text());
const proposed = JSON.parse(await Bun.file(`${import.meta.dir}/CodeSystem-cycle-year.json`).text());
const proposedCodes = new Set<string>(proposed.concept.map((c: any) => c.code));
const key = (c: { system: string; code: string }) => conceptKey(c.system, c.code);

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

/**
 * Invalid cases of the rejection table below that a JSON Schema cannot reject, each with the cross-field
 * rule it breaks (CROSS_FIELD_RULES in make-schema.ts, MODEL.md §6). Every other case must be rejected by the schema.
 */
const CROSS_FIELD_CASES: Record<string, string> = {
  "bad date": "calendar-date",
  "bad SCTID check digit": "snomed-check-digit",
  "description id, not a concept": "snomed-check-digit",
  "duplicate symptom": "unique-per-day",
  "series too long": "series-length",
  "interval outside window": "day-in-window",
  "duplicate procedure": "unique-procedure",
  "procedure partial date overlapping the window": "partial-date-before-window",
  "procedure after the window": "not-after-window",
  "condition onset after the window": "not-after-window",
  "duplicate condition": "unique-conditions",
  "coverage overlap": "no-overlap-coverage",
  "two custom series, same code": "unique-custom-code",
  "heart rate in a unit its R4 profile does not allow": "vital-sign-profile",
  "blood pressure in the wrong unit": "vital-sign-profile",
  "component reading with the wrong number of entries": "component-reading",
  "two components with one code": "component-reading",
  "component value of the wrong shape": "component-reading",
  "birth date not a date": "calendar-date",
  "birth date after window start": "not-after-window",
  "two identical timed entries": "entries",
  "the same symptom twice without a time": "entries",
  "the same medication twice at one time": "entries",
  "two bleeding entries without a time": "entries",
  "two bleeding entries at one time": "entries",
  "a timed bleeding entry contradicting the untimed one": "entries",
  "a reading entry with no component": "entries",
  "two readings without a time": "entries",
  "one component code with two units on the card": "component-reading",
  "quantity too big": "quantity-magnitude",
  "procedure time before the window": "partial-date-before-window",
};
/** More cases for the schema / cross-field split: [name, mutate(base), rule id or "schema"]. */
const SCHEMA_PROBES: [string, (m: any) => void, string][] = [
  ["onset before 1900", (m) => { m.conditions = [{ code: "95315005", onset: "1899" }]; }, "schema"],
  ["start before 2000", (m) => { m.start = "1999-12-31"; }, "schema"],
  ["start not a date at all", (m) => { m.start = "2026-1-1"; }, "schema"],
  ["unknown top-level field", (m) => { m.note = "hi"; }, "schema"],
  ["unknown field in coverage", (m) => { m.coverage = [{ series: "bleeding", start: 0, end: 1, status: "complete", reason: "x" }]; }, "schema"],
  ["unknown field in skinTemp", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", values: [10], baseline: 3400 }; }, "schema"],
  ["both interval forms", (m) => { m.intervals = [{ kind: "patch", code: "urn:x|y", value: "urn:x|z", start: 0, end: 1 }]; }, "schema"],
  ["procedure with day instead of date", (m) => { m.procedures = [{ kind: "iud-insertion", day: 3 }]; }, "schema"],
  ["bbt with its own time (times.bbt carries it)", (m) => { m.bbt = { unit: "Cel", time: "06:00", values: [3650] }; }, "schema"],
  ["Fahrenheit reading in a Celsius series", (m) => { m.bbt = { unit: "Cel", values: [9800] }; }, "schema"],
  ["time 24:00", (m) => { m.pain[1] = [{ value: 3, time: "24:00+00:00" }]; }, "schema"],
  ["a separate times record (wave 4's, now entries)", (m) => { m.times = { bleeding: ["07:00+00:00"] }; }, "schema"],
  ["seconds 60", (m) => { m.pain[1] = [{ value: 3, time: "07:00:60+00:00" }]; }, "schema"],
  ["an entry without a value", (m) => { m.pain[1] = [{ value: 3 }, { time: "07:00+00:00" }]; }, "schema"],
  ["an entry with another field", (m) => { m.pain[1] = [{ value: 3, note: "x" }]; }, "schema"],
  ["an entry's value out of range", (m) => { m.pain[1] = [{ value: 11, time: "07:00+00:00" }]; }, "schema"],
  ["absolute skin temperature as a deviation", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", values: [3300] }; }, "schema"],
  ["numeric answer to a coded question", (m) => { m.answers = [{ question: "usual-cycle-length", day: 0, value: 28 }]; }, "schema"],
  ["coded answer to a numeric question", (m) => { m.answers = [{ question: "age-at-menarche", day: 0, value: "12" }]; }, "schema"],
  ["custom series with a long-form reserved SNOMED code", (m) => { m.custom = [{ code: "http://snomed.info/sct|364316005", shape: "boolean", values: [true] }]; }, "schema"],
  ["label on a proposed concept", (m) => { m.mood[0] = "https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year|x"; m.labels = { "https://joshuamandel.com/shc2-poc/CodeSystem/cycle-year|x": "X" }; }, "schema"],
  ["label on the vital-signs category", (m) => { m.symptoms[0] = [`${SYS.obsCat}|vital-signs`]; m.labels = { [`${SYS.obsCat}|vital-signs`]: "VS" }; }, "schema"],
  ["label with trailing space", (m) => { m.symptoms[0] = ["urn:x|a"]; m.labels = { "urn:x|a": "A " }; }, "schema"],
  ["system longer than 255", (m) => { m.symptoms[0] = ["urn:" + "s".repeat(252) + "|a"]; }, "schema"],
  ["the same question twice on one day", (m) => { m.answers = [{ question: "periods-per-year", day: 0, value: 12 }, { question: "periods-per-year", day: 0, value: 11 }]; }, "unique-answer"],
  ["coverage end before start", (m) => { m.coverage = [{ series: "bleeding", start: 5, end: 2, status: "complete" }]; }, "day-in-window"],
  ["answer day outside the window", (m) => { m.answers = [{ question: "periods-per-year", day: 10, value: 12 }]; }, "day-in-window"],
  ["custom values longer than days", (m) => { m.custom = [{ code: "urn:x|a", shape: "boolean", values: Array(11).fill(true) }]; }, "series-length"],
  ["more than 20,000 facts", (m) => { m.days = 400; m.symptoms = Array.from({ length: 400 }, () => Array.from({ length: 64 }, (_, i) => `urn:x|s${i}`)); }, "fact-limit"],
  ["unpaired surrogate in a label", (m) => { m.symptoms[0] = ["urn:x|a"]; m.labels = { "urn:x|a": "A\ud800" }; }, "no-unpaired-surrogates"],
  ["SNOMED long form with a non-id code", (m) => { m.symptoms[0] = ["http://snomed.info/sct|abc"]; }, "snomed-check-digit"],
  ["leap day in a common year", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2019-02-29" }]; }, "calendar-date"],
];

describe("model validation", () => {
  test("all samples are valid", () => {
    for (const s of SAMPLES) expect(errors(s.model)).toEqual([]);
  });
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
    for (const text of ['{"start":"2026-01-01","days":2,"pain":[-0]}', '{"start":"2026-01-01","days":2.0}']) {
      expect(validateJson(text).length).toBeGreaterThan(0);
      expect(schemaCheck(JSON.parse(text))).toEqual([]);
    }
  });
  test("a model with no facts at all is valid, without warnings", () => {
    expect(validate(emptyModel("2026-01-01", 30))).toEqual([]);
  });
  test("SNOMED id check accepts every SNOMED code in the tables and the evidence file", () => {
    const ids = [...BUILTIN_SYMPTOMS, ...BUILTIN_MEDICATIONS].map((e) => e.id).filter((id) => /^\d+$/.test(id));
    for (const r of verified.rows) if (r.system === SYS.sct) ids.push(r.code);
    for (const id of ids) expect(isConceptId(id)).toBe(true);
  });
  test("intervals of one state that overlap or touch are merged by normalize", () => {
    const m = emptyModel("2026-01-01", 20); m.bleeding[0] = "light";
    m.intervals = [{ kind: "ring", start: 0, end: 5 }, { code: "http://loinc.org|8659-5", value: "http://loinc.org|LA27911-9", start: 5, end: 8 }, { kind: "ring", start: 9, end: 10 }, { kind: "patch", start: 2, end: 3 }, { kind: "ring", start: 15, end: 16 }];
    expect(errors(m)).toEqual([]);
    expect(normalize(m).intervals).toEqual([{ kind: "ring", start: 0, end: 10 }, { kind: "patch", start: 2, end: 3 }, { kind: "ring", start: 15, end: 16 }]);
    expect(roundTrip(m)).toEqual(normalize(m));
  });
  test("normalize writes built-in concepts in their canonical spelling", () => {
    const m = emptyModel("2026-01-01", 3);
    m.mood[0] = `${SYS.proposed}|valence-neutral`;
    m.pregnancyTest[1] = "http://snomed.info/sct|260385009";
    m.intervals = [{ code: "http://loinc.org|8659-5", value: "http://loinc.org|LA27903-6", start: 0, end: 2 }];
    m.procedures = [{ code: "http://snomed.info/sct|65200003", date: "2026-01-02" }];
    const n = normalize(m);
    expect(n.mood[0]).toBe("neutral");
    expect(n.pregnancyTest[1]).toBe("negative");
    expect(n.intervals[0]).toEqual({ kind: "copper-iud", start: 0, end: 2 });
    expect(n.procedures[0]).toEqual({ kind: "iud-insertion", date: "2026-01-02" });
  });
});

describe("validate is total and agrees with normalize and toBundle", () => {
  // 1. concepts with fixed displays (built-in Observation codes) used as values elsewhere
  test("built-in fact-type codes used as escape values or custom codes round-trip", () => {
    const m = emptyModel("2026-01-01", 3); m.bleeding[0] = "light";
    m.symptoms[1] = ["http://loinc.org|8310-5", `${SYS.proposed}|menstrual-bleeding`, `${SYS.obsCat}|vital-signs`, "http://loinc.org|72514-3"];
    m.mood[1] = `${SYS.proposed}|symptom`;
    m.medications[2] = [{ code: "http://loinc.org|8310-5", status: "taken" }];
    m.procedures = [{ code: `${SYS.proposed}|menstrual-flow`, date: "2026-01-03" }];
    m.custom = [{ code: `${SYS.obsCat}|vital-signs`, shape: "boolean", values: [true, null, false] }];
    expect(errors(m)).toEqual([]);
    expect(roundTrip(m)).toEqual(normalize(m));
  });
  test("the vital-signs category concept takes no label", () => {
    const m = emptyModel("2026-01-01", 1); m.symptoms[0] = [`${SYS.obsCat}|vital-signs`]; m.labels = { [`${SYS.obsCat}|vital-signs`]: "VS" };
    expect(errors(m).map((e) => e.message).join()).toMatch(/built-in concept/);
  });
  // 2. never throw
  test("non-object entries are problems, not exceptions", () => {
    const cases: any[] = [5, null, [], "x", { start: 5 },
      { start: "2026-01-01", days: 2, intervals: [5, null, "x", []] }, { start: "2026-01-01", days: 2, procedures: [5, null] },
      { start: "2026-01-01", days: 2, custom: [5, null, { shape: "coded", values: 5 }] }, { start: "2026-01-01", days: 2, bbt: 5 },
      { start: "2026-01-01", days: 2, medications: [[5, null, "x"]] }, { start: "2026-01-01", days: 2, labels: [1] }, { start: "2026-01-01", days: 2, patient: 5 }];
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
      const alts: (() => any)[] = [() => null, () => true, () => r.int(-5, 500), () => "x", () => "2026-01-01", () => r.pick(["light", "25064002", "urn:x|y", "negative", "taken"]),
        () => Array.from({ length: r.int(0, 3) }, () => junk(depth + 1)),
        () => Object.fromEntries(Array.from({ length: r.int(0, 3) }, () => [r.pick(["kind", "code", "start", "end", "day", "date", "shape", "values", "unit", "scale", "series", "status", "question", "value", "onset", "name", "version", "x"]), junk(depth + 1)])),
        () => Object.fromEntries([["start", junk(depth + 1)], ["days", junk(depth + 1)]])];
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
  // 3. non-canonical spellings are accepted everywhere and normalized
  test("long-form SNOMED and level concepts are accepted in every coded slot and normalized", () => {
    const m = emptyModel("2026-01-01", 2); m.bleeding[0] = "light";
    m.pregnancyTest[0] = "http://snomed.info/sct|260385009";
    m.mood[0] = "http://snomed.info/sct|84229001";
    m.symptoms[1] = ["http://snomed.info/sct|25064002"];
    expect(errors(m)).toEqual([]);
    const n = normalize(m);
    expect([n.pregnancyTest[0], n.mood[0], n.symptoms[1][0]]).toEqual(["negative", "84229001", "25064002"]);
    m.mood[1] = "http://snomed.info/sct|84229002"; // invalid check digit stays an error
    expect(errors(m).map((e) => e.path)).toContain("mood[1]");
  });
  // 4. dates in years 0000–0099
  test("isDate handles every year 0000–9999", () => {
    expect([isDate("0099-01-01"), isDate("0096-02-29"), isDate("0099-02-29"), isDate("2100-02-29"), isDate("2000-02-29"), isDate("0000-02-29")]).toEqual([true, true, false, false, true, true]);
    const m = emptyModel("2026-01-01", 1); (m as any).start = "0099-01-01";
    expect(errors(m).find((e) => e.path === "start")!.message).toMatch(/outside 2000-01-01/);
  });
  // 5. number spellings
  test("numbers must be plain integers: validateJson checks the spelling, validate what a parsed value shows", () => {
    const base = `{"start":"2026-01-01","days":2,"bleeding":["light",null],`;
    for (const bad of ["1e-400", "2.0", "1e1", "-0", "0.5"]) expect(validateJson(`${base}"pain":[${bad},null]}`).length).toBeGreaterThan(0);
    expect(validateJson(`${base}"pain":[3,0]}`)).toEqual([]);
    expect(validateJson(`${base}"labels":{"urn:x|a":"x 1e5 -0 2.0"},"symptoms":[["urn:x|a"],[]]}`)).toEqual([]); // numbers inside strings are text
    const m = emptyModel("2026-01-01", 2); m.bleeding[0] = "light"; m.pain[1] = -0;
    expect(errors(m).map((e) => e.message).join()).toMatch(/-0 is not allowed/);
    m.pain[1] = 2 ** 53; expect(errors(m).map((e) => e.path)).toContain("pain[1]");
  });
  // 6. unknown fields
  test("unknown fields are reported at every level", () => {
    const m: any = emptyModel("2026-01-01", 2); m.bleeding[0] = "light";
    m.note = "hi";
    m.bbt = { unit: "Cel", time: null, offset: null, values: [3650, null], device: "x" };
    m.medications[0] = [{ code: "38268001", status: "taken", dose: 1 }];
    m.intervals = [{ kind: "ring", start: 0, end: 1, note: 1 }, { kind: "patch", code: "urn:x|y", value: "urn:x|z", start: 0, end: 1 }];
    m.procedures = [{ kind: "iud-insertion", date: "2026-01-01", by: "x" }];
    m.source = { name: "A", vendor: "x" };
    m.conditions = [{ code: "95315005", severity: "mild" }];
    m.coverage = [{ series: "bleeding", start: 0, end: 1, status: "complete", reason: "x" }];
    m.answers = [{ question: "periods-per-year", day: 0, value: 12, unit: "/a" }];
    m.skinTemp = { kind: "deviation", unit: "Cel", values: [10, null], baseline: 3400 };
    m.custom = [{ code: "urn:x|b", shape: "boolean", unit: "mg", values: [true, null] }];
    m.patient = { family: "X", mrn: "1" };
    const paths = errors(m).map((e) => e.path);
    for (const p of ["note", "bbt.device", "medications[0][0]", "intervals[0].note", "intervals[1]", "procedures[0].by", "custom[0].unit", "patient.mrn",
      "source.vendor", "conditions[0].severity", "coverage[0].reason", "answers[0].unit", "skinTemp.baseline"]) expect(paths).toContain(p);
  });
});

describe("mapping round trip", () => {
  test("fromBundle(toBundle(m)) = normalize(m) on all samples", () => {
    for (const s of SAMPLES) expect(roundTrip(s.model)).toEqual(normalize(s.model));
  });
  test("round trip on 300 random models (general escapes, custom series, labels)", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const m = randomModel(seed);
      expect(errors(m)).toEqual([]);
      expect(roundTrip(m)).toEqual(normalize(m));
    }
  }, 120000);
  test("round trip at the limits: 32 custom series, 64 concepts per day, longest systems, codes and labels, extreme quantities", () => {
    for (let seed = 1; seed <= 6; seed++) {
      const m = randomModel(seed, true);
      expect(errors(m)).toEqual([]);
      const n = normalize(m);
      expect(n.custom.length).toBeGreaterThan(25);
      expect(roundTrip(m)).toEqual(n);
    }
  }, 120000);
  test("edge cases: 1 day, max days, leap day, empty", () => {
    const one = emptyModel("2028-02-29", 1); one.bleeding[0] = "heavy";
    const max = emptyModel("2099-12-31", MAX_DAYS); max.bleeding[MAX_DAYS - 1] = "no-bleeding"; max.intervals = [{ kind: "pregnant", start: 0, end: MAX_DAYS - 1 }];
    const empty = emptyModel("2026-01-01", 365);
    for (const m of [one, max, empty]) expect(roundTrip(m)).toEqual(normalize(m));
    expect(toBundle(max).entry.at(-1).resource.effectiveDateTime).toBe("2101-02-03");
  });
  test("a large Bundle is produced, and only the fact limit refuses a model", () => {
    const m = emptyModel("2026-01-01", MAX_DAYS);
    const codes = Array.from({ length: 64 }, (_, i) => `urn:example:${"x".repeat(200)}|${"c".repeat(120)}${i}`);
    m.custom = [{ code: "urn:x|big", shape: "coded", values: Array.from({ length: MAX_DAYS }, (_, d) => (d < 300 ? codes : [])) }];
    expect(validate(m).some((e) => /limit 20000/.test(e.message))).toBe(false);
    expect(stringify(toBundle(m)).length).toBeGreaterThan(4 * 1024 * 1024);
    m.custom[0]!.values = Array.from({ length: MAX_DAYS }, () => codes);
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
        // relative Type/id only from RESTful fullUrls; urn:uuid and resource:N entries are referenced by fullUrl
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
        // still refused: a profile that is not the resource's, an unresolved reference, a repeated fullUrl
        const c1 = structuredClone(b); c1.entry.find((e: any) => e.resource.resourceType === "Observation").resource.meta.profile = [PROFILE_URL("pain-x")];
        expect(() => fromBundle(c1)).toThrow();
        const c2 = structuredClone(b); c2.entry.find((e: any) => e.resource.subject).resource.subject = { reference: "Patient/nobody" };
        expect(() => fromBundle(c2)).toThrow();
        const c3 = structuredClone(b); c3.entry[1].fullUrl = c3.entry[0].fullUrl;
        expect(() => fromBundle(c3)).toThrow();
        // as R4 and the HL7 validator: no Type/id from urn:uuid or resource:N entries, no version-specific references
        const pat = b.entry.find((e: any) => e.resource.resourceType === "Patient");
        const c4 = structuredClone(b); c4.entry.find((e: any) => e.resource.subject).resource.subject = { reference: kind === "rest" ? `Patient/${pat.resource.id}/_history/1` : `Patient/${pat.resource.id}` };
        expect(() => fromBundle(c4)).toThrow();
      }
    }
  });
  test("toBundle writes fresh reference objects into every fact", () => {
    const m = emptyModel("2026-01-01", 2); m.bleeding[0] = "light"; m.pain[0] = 3; m.source = { name: "App" };
    const b = toBundle(m);
    b.entry[2].resource.subject.reference = "changed";
    b.entry[2].resource.device.reference = "changed";
    expect(SUBJECT).toEqual({ reference: "resource:0" });
    expect(b.entry[3].resource.subject).toEqual({ reference: "resource:0" });
    expect(b.entry[3].resource.device).toEqual({ reference: "resource:1" });
  });
  test("fromBundle rejects what the model forbids", () => {
    const m = emptyModel("2026-01-01", 3); m.bleeding[0] = "light"; m.bleeding[1] = "flow-none";
    const b = toBundle(m);
    const find = (b: any, d: string, code: string) => b.entry.find((e: any) => e.resource.effectiveDateTime === d && e.resource.code.coding[0].code === code);
    const variants: ((b: any) => void)[] = [
      (b) => { b.entry = b.entry.filter((e: any) => e !== find(b, "2026-01-01", "menstrual-bleeding")); },
      (b) => { find(b, "2026-01-02", "menstrual-bleeding").resource.valueBoolean = true; },
      (b) => { find(b, "2026-01-01", "menstrual-bleeding").resource.valueBoolean = false; },
      (b) => { b.entry.push(structuredClone(find(b, "2026-01-01", "menstrual-bleeding"))); },
      (b) => { find(b, "2026-01-01", "menstrual-bleeding").resource.code.coding[0].display = "Bleeding"; },
      (b) => { find(b, "2026-01-01", "menstrual-flow").resource.valueCodeableConcept.coding[0].display = "Light"; },
      (b) => { b.entry[2].resource.subject = { reference: "Patient/x" }; },
      (b) => { delete b.entry[2].resource.subject; },
      (b) => { b.entry[0].resource = { resourceType: "Patient" }; },
      (b) => { b.entry[0].resource.active = true; },
    ];
    for (const v of variants) { const c = structuredClone(b); v(c); expect(() => fromBundle(c)).toThrow(); }
    expect(fromBundle(structuredClone(b))).toEqual(normalize(m));
  });
});

describe("built-ins are spellings of custom series", () => {
  /** Facts of one Observation code, with the code removed, as canonical strings. */
  const factsOf = (b: any, codeKey: string) => b.entry.map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "Observation" && key(r.code.coding[0]) === codeKey).map((r: any) => stringify({ ...r, code: undefined }));
  const model = SAMPLES.find((s) => s.name === "power-tracker")!.model;
  const cases: [string, (m: CycleYear) => CustomSeries, string][] = [
    ["pain", (m) => ({ code: "urn:t|x", shape: "quantity", unit: "{score}", scale: 0, values: m.pain }), key(OBS.pain)],
    ["sleep", (m) => ({ code: "urn:t|x", shape: "quantity", unit: "min", scale: 0, values: m.sleep }), key(OBS.sleep)],
    ["mood", (m) => ({ code: "urn:t|x", shape: "coded", values: m.mood.map((v) => (v ? [`${SYS.proposed}|valence-${v}`] : [])) }), key(OBS.mood)],
    ["mucus", (m) => ({ code: "urn:t|x", shape: "coded", values: m.mucus.map((v) => (v ? [`${SYS.proposed}|mucus-${v}`] : [])) }), key(OBS.mucus)],
    ["symptoms", (m) => ({ code: "urn:t|x", shape: "coded", values: m.symptoms }), key(OBS.symptom)],
    ["pill", () => ({ code: "urn:t|x", shape: "boolean", values: generate({ persona: "combined-pill" }).pill.map((v) => (v == null ? null : v === "taken")) }), key(OBS.pill)],
  ];
  for (const [name, toCustom, builtinCode] of cases) {
    test(`${name}: same facts (apart from Observation.code) as the equivalent custom series`, () => {
      const src = name === "pill" ? generate({ persona: "combined-pill" }) : model;
      const custom = emptyModel(src.start, src.days); custom.bleeding[0] = "light";
      custom.source = src.source;
      custom.custom = [toCustom(src)];
      const a = factsOf(toBundle(src), builtinCode), b = factsOf(toBundle(custom), "urn:t|x");
      expect(a.length).toBeGreaterThan(10);
      expect([...b].sort()).toEqual([...a].sort()); // custom sets use generic concept order, built-in symptoms table order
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
  test("canonical form shape: Patient, Device, window, conditions, coverage, prior procedures, then dated facts in order", () => {
    for (const s of SAMPLES) {
      const b = toBundle(s.model);
      expect(Object.keys(b)).toEqual(["resourceType", "type", "entry"]);
      b.entry.forEach((e: any, i: number) => expect(e.fullUrl).toBe(`resource:${i}`));
      expect(b.entry[0].resource.resourceType).toBe("Patient");
      if (!s.model.patient) expect(b.entry[0].resource).toEqual({ resourceType: "Patient", id: "0" });
      else expect(b.entry[0].resource.id).toBeUndefined();
      const w = s.model.source ? 2 : 1;
      if (s.model.source) expect(b.entry[1].resource.resourceType).toBe("Device");
      expect(b.entry[w].resource.code.coding[0].code).toBe("tracking-window");
      const rest = b.entry.slice(w + 1).map((e: any) => e.resource);
      for (const r of [b.entry[w].resource, ...rest]) {
        expect(["Observation", "MedicationStatement", "Procedure", "Condition"]).toContain(r.resourceType);
        expect(r.subject).toEqual(SUBJECT);
        if (r.resourceType === "Observation") expect(r.device).toEqual(s.model.source ? { reference: "resource:1" } : undefined);
      }
      const kinds = rest.map((r: any) => r.resourceType === "Condition" ? 0 : r.code?.coding?.[0]?.code === "logging-completeness" ? 1
        : r.resourceType === "Procedure" && r.performedDateTime < s.model.start ? 2 : 3);
      expect([...kinds].sort()).toEqual(kinds);
      const days = rest.filter((_: any, i: number) => kinds[i] === 3).map((r: any) => (r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.performedDateTime).slice(0, 10));
      expect([...days].sort()).toEqual(days);
    }
    expect(new Set(KEY_ORDER).size).toBe(KEY_ORDER.length);
  });
  test("coarsen keeps models valid and only coarsens what it is asked to", () => {
    const m = SAMPLES[0].model;
    const c = coarsen(m, { sleepStep: 60, moodPoints: 3, bbtStep: 10 });
    expect(errors(c)).toEqual([]);
    expect(c.sleep.every((v) => v == null || v % 60 === 0)).toBe(true);
    expect(new Set(c.mood.filter(Boolean))).toEqual(new Set(["unpleasant", "neutral", "pleasant"].filter((x) => c.mood.includes(x))));
    expect(c.bbt!.values.every((v) => v == null || v % 10 === 0)).toBe(true);
    expect(c.energy).toEqual(normalize(m).energy);
  });
  test("coarsen grids wearable temperature and volume", () => {
    const m = SAMPLES.find((s) => s.name === "wearable")!.model;
    const c = coarsen(m, { skinTempStep: 5 });
    expect(c.skinTemp!.values.every((v) => v == null || v % 5 === 0)).toBe(true);
    const k = coarsen(SAMPLES.find((s) => s.name === "smart-cup-hmb")!.model, { volumeStep: 10 });
    expect(k.volume.every((v) => v == null || v % 10 === 0)).toBe(true);
    expect(errors(c)).toEqual([]); expect(errors(k)).toEqual([]);
  });
  test("persona (j) is the calendar fixture through import-ics, with no explicit negatives", async () => {
    expect(await Bun.file(`${import.meta.dir}/fixtures/ics/calendar-year.ics`).text()).toBe(CALENDAR_YEAR_ICS);
    const j = SAMPLES.find((s) => s.name === "calendar-only")!.model;
    expect(j.bleeding.some((b) => b === "no-bleeding" || b === "flow-none")).toBe(false);
    expect(j.bleeding.filter(Boolean).length).toBeGreaterThan(50);
    expect(j.coverage.map((c) => c.status)).toEqual(["complete", "incomplete", "complete"]);
  });
  test("coarsen rounds sleep at 15 minutes and leaves escape mood values unchanged", () => {
    const m = emptyModel("2026-01-01", 3); m.bleeding[0] = "light";
    m.sleep = [437, 444, 1438];
    m.mood = ["slightly-pleasant", "urn:x|calm", null];
    const c = coarsen(m, { sleepStep: 15, moodPoints: 3 });
    expect(c.sleep).toEqual([435, 450, 1440]);
    expect(c.mood).toEqual(["pleasant", "urn:x|calm", null]);
    expect(errors(c)).toEqual([]);
  });
});

describe("Observation shape of the built-in facts", () => {
  const obsOf = (b: any) => b.entry.map((e: any) => e.resource).filter((r: any) => r.resourceType === "Observation");
  const is = (r: any, c: { system: string; code: string }) => key(r.code.coding[0]) === key(c);
  test("codes, displays, value types, exactly one value[x]", () => {
    for (const s of SAMPLES) for (const r of obsOf(toBundle(s.model))) {
      expect(r.status).toBe("final");
      expect(r.code.coding).toHaveLength(1);
      const values = Object.keys(r).filter((k) => k.startsWith("value"));
      if (is(r, OBS.window)) { expect(values).toHaveLength(0); continue; }
      // a reading with components has no value of its own (vs-2: its components)
      if (r.component && !is(r, OBS.coverage)) { expect(values).toHaveLength(0); expect(r.component.length).toBeGreaterThan(0); }
      else expect(values).toHaveLength(1);
      for (const [k, type] of [["bleeding", "valueBoolean"], ["flow", "valueCodeableConcept"], ["symptom", "valueCodeableConcept"], ["pain", "valueQuantity"], ["bbt", "valueQuantity"]] as const) {
        const c = (OBS as any)[k];
        if (!is(r, c)) continue;
        expect(r.code.coding[0]).toEqual({ system: c.system, code: c.code, display: c.display });
        expect(values[0]).toBe(type);
        expect(r.effectiveDateTime).toMatch(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2})?$/);
        if (k === "pain") { expect(r.valueQuantity).toEqual({ value: r.valueQuantity.value, unit: "{score}", system: SYS.ucum, code: "{score}" }); expect(Number.isInteger(r.valueQuantity.value)).toBe(true); }
        if (k === "bbt") {
          expect(r.category).toEqual([{ coding: [{ system: SYS.obsCat, code: "vital-signs", display: "Vital Signs" }] }]);
          expect(["Cel", "[degF]"]).toContain(r.valueQuantity.code);
          expect(r.valueQuantity.unit).toBe(r.valueQuantity.code);
        }
        if (k === "flow") expect(r.valueCodeableConcept.coding[0].system).toBe(SYS.proposed);
      }
      expect(r.subject).toEqual(SUBJECT);
      const vital = R4_VITAL_SIGN_CODES.has(conceptKey(r.code.coding[0].system, r.code.coding[0].code));
      if (is(r, OBS.bbt) || vital) expect(r.category).toEqual([{ coding: [{ system: SYS.obsCat, code: "vital-signs", display: "Vital Signs" }] }]);
      else expect(r.category).toBeUndefined();
    }
  });
  test("bleeding + flow pairing and no negative from absence", () => {
    for (const s of SAMPLES) {
      const facts = obsOf(toBundle(s.model));
      const byDay = new Map<string, any[]>();
      // one bleeding state per day and time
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
      const ents = (a: unknown[] | undefined, set = false) => (a ?? []).flatMap((x) => dayEntries(x, set).map((e) => e.value));
      expect(falses).toBe(ents(m.bleeding).filter((b) => b === "no-bleeding" || b === "flow-none").length);
      expect(trues).toBe(ents(m.bleeding).filter((b) => b !== "no-bleeding" && b !== "flow-none").length);
      const count = (c: any) => facts.filter((r: any) => is(r, c)).length;
      expect(count(OBS.pain)).toBe(ents(m.pain).length);
      expect(count(OBS.symptom)).toBe(ents(m.symptoms, true).length);
      expect(count(OBS.bbt)).toBe(ents(m.bbt?.values).length);
      expect(count(OBS.mucus)).toBe(ents(m.mucus).length);
      expect(count(OBS.sex)).toBe(ents(m.sex).length);
      expect(count(OBS.sleep)).toBe(ents(m.sleep).length);
      expect(count(OBS.pill)).toBe(ents(m.pill).length);
    }
  });
});

describe("terminology", () => {
  test("every emitted code is verified, proposed (defined in CodeSystem-cycle-year.json), or a .invalid app code", () => {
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
    b.entry[3].resource.valueFoo = 1;
    expect(checkBundle(b, defs).length).toBeGreaterThan(0);
  }, 120000);
});

describe("report", () => {
  test("entropy estimate is finite and positive for every sample", () => {
    for (const s of SAMPLES) {
      const bits = Object.values(entropyBits(s.model)).reduce((a, b) => a + b, 0);
      expect(Number.isFinite(bits) && bits > 0).toBe(true);
    }
  });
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
        if (Array.isArray(v) && v.length) v[r.int(0, v.length - 1)] = r.pick([null, "x", 5, -3, 2.5, true, [], {}, "25064002", "urn:x|y", "light", { code: "urn:x|y" }]);
        else m[f] = r.pick([null, 0, "x", [], {}, 401, "2026-02-30"]);
      }
      const valid = errors(m).length === 0, schemaOk = schemaCheck(viaJson(m)).length === 0;
      if (valid) { accepted++; if (!schemaOk) throw new Error(`schema rejects a valid model: ${JSON.stringify(schemaCheck(viaJson(m)).slice(0, 3))}`); }
      else if (schemaOk) rejectedByValidateOnly++; else rejectedByBoth++;
    }
    expect(accepted).toBeGreaterThan(50);
    expect(rejectedByBoth).toBeGreaterThan(rejectedByValidateOnly);
  }, 120000);
});

describe("coverage naming a skin-temperature code", () => {
  const dev = conceptKey(OBS.skinTempDeviation.system, OBS.skinTempDeviation.code);
  const abs = conceptKey(OBS.skinTempAbsolute.system, OBS.skinTempAbsolute.code);
  const card = (kind: "deviation" | "absolute" | null, series: string) => {
    const m = emptyModel("2026-01-01", 10); m.bleeding[0] = "light";
    if (kind) m.skinTemp = { kind, unit: "Cel", values: [kind === "absolute" ? 3300 : 10] };
    m.coverage = [{ series, start: 0, end: 9, status: "complete" }];
    return m;
  };
  test("the code the card's readings use is skinTemp; the other code stays a concept; both directions round-trip", () => {
    const cases: [("deviation" | "absolute" | null), string, string, string][] = [
      [null, dev, "skinTemp", OBS.skinTempDeviation.code], [null, abs, abs, OBS.skinTempAbsolute.code],
      ["deviation", dev, "skinTemp", OBS.skinTempDeviation.code], ["deviation", abs, abs, OBS.skinTempAbsolute.code],
      ["absolute", abs, "skinTemp", OBS.skinTempAbsolute.code], ["absolute", dev, dev, OBS.skinTempDeviation.code],
    ];
    for (const [kind, series, normalized, emitted] of cases) {
      const m = card(kind, series);
      expect(errors(m)).toEqual([]);
      expect(normalize(m).coverage[0].series).toBe(normalized);
      const b = toBundle(m);
      const cov = b.entry.find((e: any) => e.resource.component).resource;
      expect(cov.component[0].valueCodeableConcept.coding[0].code).toBe(emitted);
      expect(fromBundle(JSON.parse(stringify(b)))).toEqual(normalize(m));
    }
  });
  test("the emitted code and skinTemp are one series (they may not overlap); the other code is another series", () => {
    const both = (kind: "deviation" | "absolute", series: string) => {
      const m = card(kind, series); m.coverage.push({ series: "skinTemp", start: 5, end: 9, status: "unsure" }); return errors(m);
    };
    expect(both("deviation", dev).map((e) => e.path)).toEqual(["coverage[1]"]);
    expect(both("absolute", abs).map((e) => e.path)).toEqual(["coverage[1]"]);
    expect(both("deviation", abs)).toEqual([]);
    expect(both("absolute", dev)).toEqual([]);
  });
});
