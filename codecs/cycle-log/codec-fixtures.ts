/**
 * codec-fixtures.ts — inputs for the codec tests and sizes.ts.
 *
 * `randomModel` and the invalid cases (`BAD`) are VERBATIM copies of the
 * generator and the rejection table in cycle-log.test.ts (which does not export
 * them). `copiesMatchSource()` checks the copies against that file's current text,
 * so the codec tests fail loudly if the originals change.
 * Everything below the copies is new: adversarial models for worst-case sizes.
 */
import {
  BLEEDING, BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, ENERGY, INTERVAL_KIND, LIMITS, MAX_DAYS,
  MED_STATUS, MOOD, MUCUS, OVULATION_TEST, PILL_LOG, PROCEDURE, QUESTIONS, QUESTION_NAMES, SEX, TEST_RESULT, addDays, answerNames, datedSpan,
  emptyModel, fromDecimalParts, fromHundredths, isCodedQuestion, normalize, dayEntries, perDaySeries, type CycleLog,
} from "./model.ts";
import { rng } from "./sample.ts";

// ---- verbatim copy 1 (cycle-log.test.ts) ----
const ESC_SCT = ["34363003", "399939002", "57676002", "143661000119109"];
const RXN = "http://www.nlm.nih.gov/research/umls/rxnorm";

/** A random valid model exercising every field, general escapes, custom series and labels. */
function randomModel(seed: number, atLimits = false): CycleLog {
  const r = rng(seed);
  const days = atLimits ? r.pick([1, 3, 7]) : r.chance(0.15) ? r.pick([1, 2, 400]) : r.int(1, 400);
  const start = addDays("2000-01-01", r.int(0, 34500)); // leaves room for `days` inside 2000..2099
  const dt = (i: number) => addDays(start, i);
  const m = emptyModel();
  if (atLimits) m.patient = { family: "F" + "é".repeat(62) + "z", given: ["A", "B😀", '"Q\\'], birthDate: "1900-01-01" };
  else if (r.chance(0.3)) m.patient = r.pick([{ family: "Testperson" }, { given: ["Ana", "María"] }, { birthDate: "1990" }, { birthDate: "1990-07" }, { family: "Example", given: ["Sam"], birthDate: "1994-02-09" }]);
  if (atLimits || r.chance(0.25)) {
    const off = r.pick(["-05:00", "+00:00", "+05:30", "+12:45", "-08:00"]);
    const sec = r.chance(0.3) ? `:${String(r.int(1, 59)).padStart(2, "0")}` : "";
    m.exportedAt = `${dt(days - 1)}T${String(r.int(0, 23)).padStart(2, "0")}:${String(r.int(0, 59)).padStart(2, "0")}${sec}${off}`;
  }
  const longSys = "urn:example:" + "s".repeat(LIMITS.systemMaxChars - 12);
  const weird = 'ü"\\|é 😀'; // non-ASCII, quote, backslash, pipe, space, astral
  const longCode = (i: number) => `${i}-${weird}-`.padEnd(LIMITS.codeMaxChars - 2, "x") + "z" + (i % 10);
  const appConcept = (i: number) => (atLimits ? `${r.chance(0.5) ? longSys : "https://app.invalid/cs"}|${longCode(i)}` : `https://app.invalid/cs|c${i}`);
  const anyConcept = () => r.pick([...ESC_SCT, `${RXN}|197805`, "http://loinc.org|LA27913-5", appConcept(r.int(0, 40))]);
  const dens = () => (atLimits ? 1 : r.chance(0.3) ? 0 : r.next());
  const d = { b: dens(), p: dens(), s: dens(), t: dens(), x: dens(), med: dens(), w: dens() };
  const unit = r.chance(0.5) ? "Cel" : "[degF]";
  if (d.t > 0) m.bbt = { unit, values: {} };
  const step = r.pick([1, 5, 10]);
  const setOf = (n: number, gen: () => string) => { const s = new Set<string>(); for (let k = 0; k < n * 2 && s.size < n; k++) s.add(gen()); return [...s]; };
  for (let i = 0; i < days; i++) {
    const date = dt(i);
    if (r.chance(d.b)) m.bleeding![date] = r.pick(BLEEDING);
    if (r.chance(d.p)) m.pain![date] = r.int(0, 10);
    if (r.chance(d.s)) m.symptoms![date] = setOf(atLimits ? 64 : r.int(1, 5), () => (r.chance(0.7) ? r.pick(BUILTIN_SYMPTOMS).id : anyConcept()));
    if (m.bbt && r.chance(d.t)) m.bbt.values![date] = fromHundredths(Math.round((unit === "Cel" ? r.int(3500, 3800) : r.int(9500, 10000)) / step) * step);
    const coded = <T extends string>(levels: readonly T[]) => (r.chance(0.85) ? r.pick(levels) : anyConcept());
    if (r.chance(d.x)) m.mucus![date] = coded(MUCUS);
    if (r.chance(d.x)) m.ovulationTest![date] = coded(OVULATION_TEST);
    if (r.chance(d.x / 4)) m.progesteroneTest![date] = coded(TEST_RESULT);
    if (r.chance(d.x / 4)) m.pregnancyTest![date] = coded(TEST_RESULT);
    if (r.chance(d.w)) m.sex![date] = coded(SEX);
    if (r.chance(d.w)) m.mood![date] = coded(MOOD);
    if (r.chance(d.w)) m.energy![date] = coded(ENERGY);
    if (r.chance(d.w)) m.sleep![date] = r.int(0, 1440);
    if (r.chance(d.med)) m.pill![date] = r.pick(PILL_LOG);
    if (r.chance(d.med)) m.medications![date] = setOf(atLimits ? 64 : r.int(1, 3), () => (r.chance(0.6) ? r.pick(BUILTIN_MEDICATIONS).id : r.chance(0.5) ? `${RXN}|${r.pick(["197805", "849574", "313161"])}` : anyConcept()))
      .map((code) => ({ code, status: r.pick(MED_STATUS) }));
  }
  const nCustom = atLimits ? LIMITS.maxCustomSeries : r.int(0, 6);
  for (let c = 0; c < nCustom; c++) {
    const code = r.chance(0.3) && !atLimits ? r.pick(["http://loinc.org|41950-7", "http://loinc.org|93831-6", "25064002"]) + "" : appConcept(1000 + c);
    if (m.custom!.some((x) => x.code === code)) continue;
    const shape = r.pick(["boolean", "coded", "quantity"] as const);
    const fill = atLimits ? 1 : r.next();
    if (shape === "boolean") {
      const values: Record<string, boolean> = {};
      for (let i = 0; i < days; i++) if (r.chance(fill)) values[dt(i)] = r.chance(0.5);
      m.custom!.push({ code, shape, values });
    } else if (shape === "coded") {
      const values: Record<string, string[]> = {};
      for (let i = 0; i < days; i++) if (r.chance(fill)) values[dt(i)] = setOf(atLimits ? 64 : r.int(1, 3), anyConcept);
      m.custom!.push({ code, shape, values });
    } else {
      const scale = r.int(0, LIMITS.quantityMaxScale);
      const values: Record<string, number> = {};
      for (let i = 0; i < days; i++) if (r.chance(fill)) {
        values[dt(i)] = atLimits
          ? r.pick([999_999_999.999999, -999_999_999.999999, 0, fromDecimalParts(1, scale), fromDecimalParts(-1, scale)])
          : fromDecimalParts(r.int(-100000, 100000), scale);
      }
      m.custom!.push({ code, shape, unit: r.pick(["mg", "/min", "{steps}", "Cel", "kg", "10*3/uL"]), values });
    }
  }
  for (let k = r.int(0, atLimits ? 20 : 4); k > 0; k--) {
    const a = r.int(0, days - 1), b = r.int(a, days - 1);
    const sa = dt(a), sb = dt(b);
    const iv = r.chance(0.6) ? { kind: r.pick(INTERVAL_KIND), start: sa, end: sb } : { code: "http://loinc.org|8659-5", value: r.pick(["http://loinc.org|LA27913-5", "http://loinc.org|LA27905-1", appConcept(2000 + k)]), start: sa, end: sb };
    const same = (x: any) => ("kind" in x && "kind" in iv ? x.kind === iv.kind : "code" in x && "code" in iv ? x.value === iv.value : false);
    if (!m.intervals!.some((x) => same(x) && x.start <= sb && sa <= x.end)) m.intervals!.push(iv as any);
  }
  for (let k = r.int(0, atLimits ? 20 : 3); k > 0; k--) {
    const y = r.int(1950, +start.slice(0, 4) - 1);
    const date = r.chance(0.5) ? dt(r.int(0, days - 1)) : r.pick([`${y}`, `${y}-0${r.int(1, 9)}`, `${y}-1${r.int(0, 2)}-1${r.int(0, 9)}`]);
    const p = r.chance(0.6) ? { kind: r.pick(PROCEDURE), date } : { code: r.pick(["176837007", appConcept(3000 + k)]), date };
    m.procedures!.push(p as any); // the same procedure twice is two procedures
  }
  // source, conditions, answers, volume, wearable temperature
  if (atLimits || r.chance(0.3)) m.source = { name: atLimits ? ("App " + weird).padEnd(64, "x") : "App", ...(atLimits || r.chance(0.5) ? { version: atLimits ? "v".repeat(32) : "1.0" } : {}) };
  const conds: string[] = []; // a condition may be stated more than once, even differently
  for (let k = atLimits ? 18 : r.int(0, 4); k > 0; k--) conds.push(r.chance(0.7) ? r.pick(BUILTIN_CONDITIONS).id : r.pick([...ESC_SCT, appConcept(4000 + k)]));
  m.conditions = conds.map((code) => ({ code, ...(r.chance(0.6) ? { status: r.pick(["active", "resolved"] as const) } : {}), ...(r.chance(0.5) ? { onset: r.pick(["1999", "1990-04", "1985-12-31"]) } : {}) }));
  for (let k = atLimits ? 30 : r.int(0, 3); k > 0; k--) {
    const question = r.pick(QUESTION_NAMES), date = dt(r.int(0, days - 1));
    // a question may be answered more than once on a day, even differently (at the limits, once: the cards are near full)
    if (atLimits && m.answers!.some((x) => x.question === question && x.date === date)) continue;
    const range = (QUESTIONS[question] as any).range;
    const value = isCodedQuestion(question) ? (r.chance(0.85) ? r.pick(answerNames(question)) : appConcept(6000 + k)) : r.int(range[0], range[1]);
    m.answers!.push({ question, date, value });
  }
  if (r.chance(d.b)) {
    for (let i = 0; i < days; i++) if (r.chance(0.3)) m.volume![dt(i)] = r.int(0, 500);
  }
  if (atLimits || r.chance(0.2)) m.reduced = atLimits || r.chance(0.5);
  // a series of readings with components: blood pressure, or an app's own reading with every component shape
  if (atLimits || r.chance(0.3)) {
    const bp = !atLimits && r.chance(0.5);
    const comps: any[] = bp
      ? [{ code: "http://loinc.org|8480-6", shape: "quantity", unit: "mm[Hg]" }, { code: "http://loinc.org|8462-4", shape: "quantity", unit: "mm[Hg]" }]
      : Array.from({ length: atLimits ? LIMITS.maxComponents : r.int(1, 4) }, (_, j) => (j % 3 === 0 ? { code: appConcept(7000 + j), shape: "quantity", unit: "mg" } : j % 3 === 1 ? { code: appConcept(7000 + j), shape: "boolean" } : { code: appConcept(7000 + j), shape: "coded" }));
    const value = (k: any) => (k.shape === "boolean" ? r.chance(0.5) : k.shape === "coded" ? anyConcept() : bp ? r.int(60, 160) : fromDecimalParts(r.int(-100000, 100000), r.int(0, 2)));
    const fill = atLimits ? 1 : r.next();
    if (m.custom!.length >= LIMITS.maxCustomSeries) m.custom!.pop();
    const values: Record<string, any> = {};
    for (let i = 0; i < days; i++) if (r.chance(fill)) values[dt(i)] = comps.map((k) => (r.chance(0.85) ? value(k) : null));
    m.custom!.push({ code: bp ? "http://loinc.org|85354-9" : appConcept(7100), shape: "components", components: comps, values } as any);
  }
  if (r.chance(d.t)) {
    const kind = r.pick(["deviation", "absolute"] as const), unit = r.pick(["Cel", "[degF]"] as const);
    const range = { deviation: { Cel: [-500, 500], "[degF]": [-900, 900] }, absolute: { Cel: [2500, 4000], "[degF]": [7700, 10400] } }[kind][unit];
    const values: Record<string, number> = {};
    for (let i = 0; i < days; i++) if (r.chance(0.7)) values[dt(i)] = fromHundredths(r.int(range[0], range[1]));
    m.skinTemp = { kind, unit, values };
  }
  addTimes(m, seed, atLimits, start, days);
  // labels for a random share of the escapes (all of them at limits), with tricky characters
  const labels: Record<string, string> = {};
  const norm = normalize(m);
  const esc = new Set<string>();
  const items = (map: Record<string, unknown> | null | undefined) => Object.values(map ?? {}).flatMap((x) => dayEntries(x, true).map((e) => e.value));
  for (const x of [...items(norm.symptoms), ...items(norm.medications).map((e) => e.code), ...(norm.custom ?? []).flatMap((c) => [c.code, ...(c.shape === "coded" ? items(c.values) : [])]),
    ...(norm.conditions ?? []).map((c) => c.code)]) esc.add(x);
  for (const k of esc) {
    if (BUILTIN_SYMPTOMS.some((e) => e.id === k) || BUILTIN_CONDITIONS.some((e) => e.id === k) || /^\d+$/.test(k) || /^(http:\/\/loinc\.org|http:\/\/www\.nlm\.nih\.gov)/.test(k)) continue; // built-ins and standard codes carry no label
    if (Object.keys(labels).length >= LIMITS.maxLabels) break;
    if (atLimits || r.chance(0.3)) labels[k] = atLimits ? (`Label ${weird} ` + k).slice(0, LIMITS.labelMaxChars - 1) + "." : `Label for ${k.slice(-6)}`;
  }
  m.labels = labels;
  for (const [k, s] of Object.entries(m.symptoms ?? {})) if (Array.isArray(s)) m.symptoms![k] = [...s].reverse() as any;
  m.intervals!.reverse();
  m.custom!.reverse();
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
  const offs = ["-05:00", "-04:00", "+00:00", "+05:30", "+05:45", "+14:00", "-12:00", "-09:30", "+12:45"];
  const offMode = atLimits ? 2 : r.int(0, 2), o1 = r.pick(offs), o2 = r.pick(offs), cut = addDays(start, r.int(0, days));
  const off = (date: string) => (offMode === 0 ? o1 : offMode === 1 ? (date < cut ? o1 : o2) : r.pick(offs));
  const tod = (min: number, sec: number, date: string) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}${sec || r.chance(0.05) ? ":" + pad(sec) : ""}${off(date)}`;
  for (const sr of perDaySeries(m)) {
    if (!atLimits && r.chance(0.5)) continue;
    // 0 one time, 1 habitual, 2 uniform, 3 uniform, 4 habitual with seconds; the costly ones (2-4) are sparse so most cards still fit
    const mode = atLimits ? r.int(2, 4) : r.pick([0, 0, 1, 1, 1, 2, 3, 4]), mean = r.int(0, 1439), grid = r.pick([1, 1, 5, 15, 60]);
    const fill = mode >= 2 ? r.pick([0.05, 0.2]) : r.pick([1, 1, 0.5, 0.1]);
    const repeat = atLimits ? 0.5 : r.pick([0, 0, 0.05, 0.3]);
    const time = (date: string) => {
      const min = mode === 0 ? mean : mode === 1 || mode === 4 ? Math.min(1439, Math.max(0, Math.round((mean + (r.next() - 0.5) * 120) / grid) * grid)) : r.int(0, 1439);
      return tod(min, mode === 4 || (atLimits && r.chance(0.5)) ? r.int(0, 59) : 0, date);
    };
    const keys = Object.keys(sr.map);
    keys.forEach((date, idx) => {
      const slot = sr.map[date];
      const es = dayEntries(slot, sr.set).filter((e) => !(Array.isArray(e.value) && !sr.set && e.value.every((v: unknown) => v == null))); // a reading records something
      if (!es.length || (atLimits && idx > 0)) return; // at limits: the first date of each series (the cards are already near full)
      const out: { value: any; time: string | null }[] = es.map((e, i) => ({ value: e.value, time: (atLimits ? i < 1 : r.chance(fill)) ? time(date) : null }));
      let extra = false;
      if (r.chance(repeat)) {
        const e = r.pick(out), k = r.int(0, 3);
        const other = Object.values(sr.map).flatMap((s) => dayEntries(s, sr.set)).map((x) => x.value).filter((v) => !(Array.isArray(v) && !sr.set && v.every((c: unknown) => c == null)));
        const value = k === 3 && other.length ? r.pick(other) : e.value;
        out.push({ value, time: k === 0 ? time(date) : k === 1 ? e.time : k === 2 ? null : r.chance(0.5) ? e.time : null });
        extra = true;
      }
      if (!extra && out.every((x) => x.time == null)) return;
      sr.map[date] = out.map((x) => (x.time == null ? { value: x.value } : { value: x.value, time: x.time }));
    });
  }
  for (const a of m.answers ?? []) if (atLimits || r.chance(0.5)) a.time = tod(r.int(0, 1439), r.chance(0.2) ? r.int(1, 59) : 0, a.date);
  for (const p of m.procedures ?? []) if (p.date.length === 10 && (atLimits || r.chance(0.5))) p.time = tod(r.int(0, 1439), 0, p.date);
}

// ---- end of verbatim copy 1 ----

export { randomModel };

/** The invalid-model table of cycle-log.test.ts: [name, mutate(base), path, message]. */
export function badCases(): { base: () => CycleLog; bad: [string, (m: any) => void, string, RegExp][] } {
// ---- verbatim copy 2 (cycle-log.test.ts) ----
  const base = () => { const m = emptyModel(); m.bleeding!["2026-01-01"] = "light"; return m; };
  const bad: [string, (m: any) => void, string, RegExp][] = [
    ["bad date key", (m) => { m.bleeding["2026-02-30"] = "light"; }, 'bleeding["2026-02-30"]', /calendar date/],
    ["null in date map", (m) => { m.bleeding["2026-01-02"] = null; }, 'bleeding["2026-01-02"]', /null is not allowed/],
    ["dates span > max", (m) => { m.bleeding["2055-01-01"] = "light"; }, "", /span.*limit 10000/],
    ["bleeding value", (m) => { m.bleeding["2026-01-01"] = "gushing"; }, 'bleeding["2026-01-01"]', /2026-01-01/],
    ["pain 11", (m) => { m.pain["2026-01-02"] = 11; }, 'pain["2026-01-02"]', /0\.\.10.*custom quantity/],
    ["pain 2.5", (m) => { m.pain["2026-01-02"] = 2.5; }, 'pain["2026-01-02"]', /integer/],
    ["bad SCTID check digit", (m) => { m.symptoms["2026-01-03"] = ["431416002"]; }, 'symptoms["2026-01-03"][0]', /Verhoeff.*2026-01-03/],
    ["description id, not a concept", (m) => { m.symptoms["2026-01-03"] = ["2154741012"]; }, 'symptoms["2026-01-03"][0]', /partition/],
    ["concept without system", (m) => { m.symptoms["2026-01-03"] = ["headache"]; }, 'symptoms["2026-01-03"][0]', /neither a SNOMED CT id nor/],
    ["relative system", (m) => { m.symptoms["2026-01-03"] = ["codes|x"]; }, 'symptoms["2026-01-03"][0]', /absolute URI/],
    ["code too long", (m) => { m.symptoms["2026-01-03"] = ["urn:x|" + "a".repeat(LIMITS.codeMaxChars + 1)]; }, 'symptoms["2026-01-03"][0]', /limit 128/],
    ["code with control char", (m) => { m.symptoms["2026-01-03"] = ["urn:x|a\nb"]; }, 'symptoms["2026-01-03"][0]', /control/],
    ["code with double space", (m) => { m.symptoms["2026-01-03"] = ["urn:x|a  b"]; }, 'symptoms["2026-01-03"][0]', /whitespace/],
    ["bbt out of range", (m) => { m.bbt = { unit: "Cel", values: { "2026-01-01": 45 } }; }, 'bbt.values["2026-01-01"]', /34\.\.42/],
    ["bbt too many decimals", (m) => { m.bbt = { unit: "Cel", values: { "2026-01-01": 36.523 } }; }, 'bbt.values["2026-01-01"]', /2 decimal/],
    ["bbt with a time field", (m) => { m.bbt = { unit: "Cel", time: "06:30", values: { "2026-01-01": 36.5 } }; }, "bbt.time", /not carried|unknown|not a field/],
    ["excludeReason without excluded", (m) => { m.bbt = { unit: "Cel", values: { "2026-01-01": [{ value: 36.5, excludeReason: "fever" }] } }; }, 'bbt.values["2026-01-01"][0].excludeReason', /excluded: true/],
    ["exportedAt not a real calendar date", (m) => { m.exportedAt = "2026-02-30T12:00+00:00"; }, "exportedAt", /calendar date/],
    ["exportedAt with Z", (m) => { m.exportedAt = "2026-01-01T12:00:00Z"; }, "exportedAt", /UTC offset/],
    ["time without an offset", (m) => { m.pain["2026-01-02"] = [{ value: 3, time: "07:00" }]; }, 'pain["2026-01-02"][0].time', /UTC offset/],
    ["time with offset -00:00", (m) => { m.pain["2026-01-02"] = [{ value: 3, time: "07:00-00:00" }]; }, 'pain["2026-01-02"][0].time', /not -00:00/],
    ["time offset not on a quarter hour", (m) => { m.pain["2026-01-02"] = [{ value: 3, time: "07:00+05:20" }]; }, 'pain["2026-01-02"][0].time', /00\/15\/30\/45/],
    ["an entry's value out of range", (m) => { m.pain["2026-01-02"] = [{ value: 11, time: "07:00+00:00" }]; }, 'pain["2026-01-02"][0].value', /0\.\.10/],
    ["an entry without a value", (m) => { m.pain["2026-01-02"] = [{ value: 3 }, { time: "07:00+00:00" }]; }, 'pain["2026-01-02"][1]', /must be an entry/],
    ["an entry with another field", (m) => { m.pain["2026-01-02"] = [{ value: 3, note: "x" }]; }, 'pain["2026-01-02"][0].note', /unknown field/],
    ["one component code with two units on the card", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "mg" }], values: { "2026-01-01": [1] } }, { code: "urn:x|s", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "g" }], values: { "2026-01-01": [1] } }]; }, "custom[1].components[0]", /one shape and unit/],
    ["a reading entry with no component", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }], values: { "2026-01-01": [{ value: [null], time: "07:00+00:00" }] } }]; }, 'custom[0].values["2026-01-01"][0].value', /records no component/],
    ["procedure time on partial date", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2019-05", time: "07:00+00:00" }]; }, "procedures[0].time", /full YYYY-MM-DD/],
    ["answer time malformed", (m) => { m.answers = [{ question: "periods-per-year", date: "2026-01-01", value: 12, time: "7:00+00:00" }]; }, "answers[0].time", /not a time of day/],
    ["sleep > 24 h", (m) => { m.sleep["2026-01-04"] = 1441; }, 'sleep["2026-01-04"]', /0\.\.1440/],
    ["mood not a level or concept", (m) => { m.mood["2026-01-04"] = "great"; }, 'mood["2026-01-04"]', /neither a level/],
    ["pill value", (m) => { m.pill["2026-01-04"] = "late"; }, 'pill["2026-01-04"]', /taken, missed/],
    ["med status", (m) => { m.medications["2026-01-04"] = [{ code: "38268001", status: "maybe" }]; }, 'medications["2026-01-04"][0]', /status/],
    ["med dose non-positive", (m) => { m.medications["2026-01-04"] = [{ code: "38268001", status: "taken", dose: { value: 0, unit: "mg" } }]; }, 'medications["2026-01-04"][0]', /positive decimal/],
    ["med dose too many decimals", (m) => { m.medications["2026-01-04"] = [{ code: "38268001", status: "taken", dose: { value: 1.1234567, unit: "mg" } }]; }, 'medications["2026-01-04"][0]', /6 decimal/],
    ["med dose legacy scale field", (m) => { m.medications["2026-01-04"] = [{ code: "38268001", status: "taken", dose: { value: 400, scale: 0, unit: "mg" } }]; }, 'medications["2026-01-04"][0]', /unknown field/],
    ["interval start after end", (m) => { m.intervals = [{ kind: "pregnant", start: "2026-01-10", end: "2026-01-05" }]; }, "intervals[0]", /after end/],
    ["interval with a per-day built-in code", (m) => { m.intervals = [{ code: "http://loinc.org|72514-3", value: "urn:x|y", start: "2026-01-01", end: "2026-01-02" }]; }, "intervals[0].code", /per-day series code/],
    ["procedure date not a date", (m) => { m.procedures = [{ kind: "hysterectomy", date: "2021-13" }]; }, "procedures[0].date", /FHIR date/],
    ["volume over 500 mL", (m) => { m.volume["2026-01-01"] = 501; }, 'volume["2026-01-01"]', /0\.\.500/],
    ["skin temperature outside range", (m) => { m.skinTemp = { kind: "deviation", unit: "Cel", values: { "2026-01-01": 6 } }; }, 'skinTemp.values["2026-01-01"]', /-5\.\.5/],
    ["skin temperature kind", (m) => { m.skinTemp = { kind: "relative", unit: "Cel", values: { "2026-01-01": 0.1 } }; }, "skinTemp.kind", /deviation or absolute/],
    ["condition status", (m) => { m.conditions = [{ code: "95315005", status: "confirmed" }]; }, "conditions[0].status", /active or resolved/],
    ["answer value out of range", (m) => { m.answers = [{ question: "missed-periods-3-months", date: "2026-01-01", value: 4 }]; }, "answers[0].value", /0\.\.3/],
    ["answer to an unknown question", (m) => { m.answers = [{ question: "favourite-colour", date: "2026-01-01", value: 1 }]; }, "answers[0].question", /not one of/],
    ["coded answer not an answer", (m) => { m.answers = [{ question: "period-in-last-year", date: "2026-01-01", value: "maybe" }]; }, "answers[0].value", /neither an answer/],
    ["source name too long", (m) => { m.source = { name: "x".repeat(65) }; }, "source.name", /limit 64/],
    ["custom uses a built-in code", (m) => { m.custom = [{ code: "http://loinc.org|72514-3", shape: "quantity", unit: "{score}", values: { "2026-01-01": 3 } }]; }, "custom[0].code", /built-in series/],
    ["heart rate in a unit its R4 profile does not allow", (m) => { m.custom = [{ code: "http://loinc.org|8867-4", shape: "quantity", unit: "{beats}/min", values: { "2026-01-01": 60 } }]; }, "custom[0].unit", /heartrate profile/],
    ["blood pressure in the wrong unit", (m) => { m.custom = [{ code: "http://loinc.org|85354-9", shape: "components", components: [{ code: "http://loinc.org|8480-6", shape: "quantity", unit: "kPa" }], values: { "2026-01-01": [16] } }]; }, "custom[0].components[0].unit", /mm\[Hg\]/],
    ["component reading with the wrong number of entries", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }, { code: "urn:x|b", shape: "quantity", unit: "mg" }], values: { "2026-01-01": [true] } }]; }, 'custom[0].values["2026-01-01"]', /one entry per component/],
    ["two components with one code", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }, { code: "urn:x|a", shape: "coded" }], values: { "2026-01-01": [true, null] } }]; }, "custom[0].components[1].code", /already uses/],
    ["component value of the wrong shape", (m) => { m.custom = [{ code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }], values: { "2026-01-01": [1] } }]; }, 'custom[0].values["2026-01-01"][0]', /true, false or null/],
    ["reduced not a boolean", (m) => { m.reduced = "yes"; }, "reduced", /true, false or null/],
    ["two custom series, same code", (m) => { m.custom = [{ code: "urn:x|a", shape: "boolean", values: { "2026-01-01": true } }, { code: "urn:x|a", shape: "boolean", values: { "2026-01-01": false } }]; }, "custom[1].code", /one series per code/],
    ["custom shape", (m) => { m.custom = [{ code: "urn:x|a", shape: "text", values: { "2026-01-01": "hi" } }]; }, "custom[0].shape", /boolean, coded, quantity or components/],
    ["quantity too big", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "mg", values: { "2026-01-01": 10 ** 9 } }]; }, 'custom[0].values["2026-01-01"]', /1,000,000,000/],
    ["custom quantity too many decimals", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "mg", values: { "2026-01-01": 1.1234567 } }]; }, 'custom[0].values["2026-01-01"]', /6 decimal/],
    ["custom quantity legacy scale field", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "mg", scale: 0, values: { "2026-01-01": 1 } }]; }, "custom[0].scale", /unknown field/],
    ["unit with space", (m) => { m.custom = [{ code: "urn:x|a", shape: "quantity", unit: "m g", values: { "2026-01-01": 1 } }]; }, "custom[0].unit", /UCUM/],
    ["too many custom series", (m) => { m.custom = Array.from({ length: 33 }, (_, i) => ({ code: `urn:x|s${i}`, shape: "boolean", values: { "2026-01-01": true } })); }, "custom", /limit 32/],
    ["label on a built-in", (m) => { m.symptoms["2026-01-01"] = ["25064002"]; m.labels = { "25064002": "Headache" }; }, 'labels["25064002"]', /built-in/],
    ["label on a SNOMED escape", (m) => { m.symptoms["2026-01-01"] = ["399939002"]; m.labels = { "399939002": "Excess hair" }; }, 'labels["399939002"]', /well-known terminology/],
    ["patient extra field", (m) => { m.patient = { family: "X", mrn: "123" }; }, "patient.mrn", /not carried/],
    ["patient name too long", (m) => { m.patient = { family: "x".repeat(65) }; }, "patient.family", /limit 64/],
    ["too many given names", (m) => { m.patient = { given: ["a", "b", "c", "d"] }; }, "patient.given", /limit 3/],
    ["birth date not a date", (m) => { m.patient = { birthDate: "1990-02-30" }; }, "patient.birthDate", /FHIR date/],
    ["label too long", (m) => { m.symptoms["2026-01-01"] = ["urn:x|a"]; m.labels = { "urn:x|a": "x".repeat(201) }; }, 'labels["urn:x|a"]', /limit 200/],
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
  const m = emptyModel();
  const bbt: Record<string, number> = {};
  for (let d = 0; d < days; d++) {
    const date = addDays("2026-01-01", d);
    m.bleeding![date] = d % 2 ? "heavy" : "no-bleeding";
    m.pain![date] = d % 2 ? 10 : 0;
    m.mood![date] = d % 2 ? "very-pleasant" : "very-unpleasant";
    m.sleep![date] = d % 2 ? 1440 : 0;
    if (d % 2) m.symptoms![date] = BUILTIN_SYMPTOMS.slice(0, 10).map((e) => e.id);
    bbt[date] = d % 2 ? 42 : 34;
  }
  m.bbt = { unit: "Cel", values: bbt };
  return normalize(m);
}

/** Uniformly random values in every built-in series (seeded). */
export function uniformNoise(seed: number, days = 365): CycleLog {
  const r = rng(seed);
  const m = emptyModel();
  const bbt: Record<string, number> = {};
  for (let d = 0; d < days; d++) {
    const date = addDays("2026-01-01", d);
    if (r.chance(0.5)) m.bleeding![date] = r.pick(BLEEDING);
    if (r.chance(0.5)) m.pain![date] = r.int(0, 10);
    if (r.chance(0.5)) m.mucus![date] = r.pick(MUCUS);
    if (r.chance(0.5)) m.ovulationTest![date] = r.pick(OVULATION_TEST);
    if (r.chance(0.5)) m.progesteroneTest![date] = r.pick(TEST_RESULT);
    if (r.chance(0.5)) m.pregnancyTest![date] = r.pick(TEST_RESULT);
    if (r.chance(0.5)) m.sex![date] = r.pick(SEX);
    if (r.chance(0.5)) m.mood![date] = r.pick(MOOD);
    if (r.chance(0.5)) m.energy![date] = r.pick(ENERGY);
    if (r.chance(0.5)) m.sleep![date] = r.int(0, 1440);
    if (r.chance(0.5)) m.pill![date] = r.pick(PILL_LOG);
    const syms = BUILTIN_SYMPTOMS.filter(() => r.chance(0.1)).map((e) => e.id);
    if (syms.length) m.symptoms![date] = syms;
    const meds = BUILTIN_MEDICATIONS.filter(() => r.chance(0.2)).map((e) => ({ code: e.id, status: r.pick(MED_STATUS) }));
    if (meds.length) m.medications![date] = meds;
    if (r.chance(0.5)) bbt[date] = fromHundredths(r.int(3400, 4200));
  }
  if (Object.keys(bbt).length) m.bbt = { unit: "Cel", values: bbt };
  return normalize(m);
}

/** 32 custom series of every shape, dense, random (the format's widest content). */
export function maxCustom(seed: number, days = 60): CycleLog {
  const r = rng(seed);
  const m = emptyModel();
  m.bleeding!["2026-01-01"] = "light";
  for (let c = 0; c < LIMITS.maxCustomSeries; c++) {
    const code = `${APP}|series-${c}`;
    const shape = (["boolean", "coded", "quantity"] as const)[c % 3];
    if (shape === "boolean") {
      const values: Record<string, boolean> = {};
      for (let d = 0; d < days; d++) values[addDays("2026-01-01", d)] = r.chance(0.5);
      m.custom!.push({ code, shape, values });
    } else if (shape === "coded") {
      const values: Record<string, string[]> = {};
      for (let d = 0; d < days; d++) {
        const items = Array.from({ length: r.int(0, 4) }, (_, k) => `${APP}|v${c}-${r.int(0, 30)}-${k}`).filter((x, i, a) => a.indexOf(x) === i);
        if (items.length) values[addDays("2026-01-01", d)] = items;
      }
      m.custom!.push({ code, shape, values });
    } else {
      const scale = r.int(0, 6);
      const values: Record<string, number> = {};
      for (let d = 0; d < days; d++) values[addDays("2026-01-01", d)] = fromDecimalParts(r.int(-999999999, 999999999), scale);
      m.custom!.push({ code, shape, unit: "mg", values });
    }
  }
  return normalize(m);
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
    () => (x.bleeding[date] = r.pick(["gushing", 3, true, "", null])),
    () => (x.pain[date] = r.pick([11, -1, 2.5, "3", null])),
    () => (x.sleep[date] = r.pick([1441, -5, 30.5, null])),
    () => (x.mood[date] = r.pick(["great", 7, "urn:x|", "|x", "http://snomed.info/sct|260385009"])),
    () => (x.symptoms[date] = [r.pick(["431416002", "headache", "codes|x", "urn:x|a  b", "urn:x|a\nb"])]),
    () => (x.medications[date] = [{ code: "38268001", status: r.pick(["maybe", null, 1]) }]),
    () => (x.bbt = { unit: r.pick(["Cel", "K"]), values: { [date]: r.pick([33, 43, 36.505]) }, ...(r.chance(0.3) ? { time: "06:00" } : {}) }),
    () => {
      const k = r.pick(["bleeding", "pain", "symptoms", "medications", "mood", "sleep"]);
      const t = r.pick(["6:00+00:00", "24:00+00:00", "07:60+00:00", "07:00:60+00:00", "07:00", "07:00-00:00", "07:00+15:00", "07:00+05:20", "07:00Z", 700, "07:00+00:00", "07:00:00+00:00", null]);
      const v = k === "bleeding" ? r.pick(["light", "no-bleeding", "gushing"]) : k === "pain" ? r.pick([3, 11, "3"]) : k === "sleep" ? r.pick([400, 1441])
        : k === "mood" ? r.pick(["pleasant", "great"]) : k === "medications" ? r.pick([{ code: "38268001", status: "taken" }, { code: "38268001" }, "38268001"]) : r.pick(["25064002", "headache", 5]);
      const e = (vv: unknown, tt: unknown) => (tt === null ? { value: vv } : { value: vv, time: tt });
      const day = r.pick([[e(v, t)], [e(v, t), e(v, t)], [e(v, null), e(v, "08:00+00:00")], [e(v, t), { time: "08:00+00:00" }], [e(v, t), { value: v, note: 1 }], [e(v, t), v], [e("no-bleeding", null), e("light", "08:00+00:00")]]);
      x[k] = { ...(x[k] ?? {}), [r.chance(0.2) ? "2026-02-30" : date]: day };
    },
    () => (x.answers = [...(x.answers ?? []), { question: "age-at-menarche", date, value: 12, time: r.pick(["7:00+00:00", "07:00", 7, "07:00:00+00:00"]) }]),
    () => (x.procedures = [...(x.procedures ?? []), { kind: "hysterectomy", date: r.pick(["2019", "2019-05", date]), time: r.pick(["07:00+00:00", "7:00"]) }]),
    () => (x.intervals = [...(x.intervals ?? []), { kind: r.pick(["ring", "bogus"]), start: r.pick(["2026-01-10", "1999-12-31", date]), end: r.pick(["2026-01-01", "2100-01-01", date]) }]),
    () => (x.procedures = [...(x.procedures ?? []), { kind: "iud-insertion", date: r.pick(["1899", "2026-13", "2151", 20260101]) }]),
    () => (x.volume = { ...(x.volume ?? {}), [date]: r.pick([501, -1, 2.5, "10"]) }),
    () => (x.skinTemp = { kind: r.pick(["deviation", "relative"]), unit: r.pick(["Cel", "K"]), values: { [date]: r.pick([6, -6, 0.125, 0.1]) } }),
    () => (x.source = r.pick([{ name: "" }, { name: "x".repeat(65) }, { name: "App", version: "v".repeat(33) }, { name: "App", build: "1" }, "App", { version: "1" }])),
    () => (x.exportedAt = r.pick(["2026-01-01T12:00:00Z", "2026-02-30T12:00+00:00", "2026-01-01", "2026-01-01T12:00-00:00", "2026-01-01T12:00+00:00"])),
    () => (x.conditions = [...(x.conditions ?? []), r.pick([{ code: "95315005", status: "confirmed" }, { code: "95315005", onset: "2199" }, { code: "headache" }, { code: "95315005", onset: "1899-01" }, { code: "95315005", severity: "mild" }])]),
    () => (x.reduced = r.pick(["yes", 1, [], {}])),
    () => (x.custom = [...(x.custom ?? []), r.pick([
      { code: "urn:x|r", shape: "components", components: [], values: {} },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "boolean" }], values: { [date]: [true, false] } },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "mg" }], values: { [date]: [true] } },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "coded" }, { code: "urn:x|a", shape: "boolean" }], values: { [date]: ["urn:x|v", true] } },
      { code: "urn:x|r", shape: "components", components: [{ code: "urn:x|a", shape: "components" }], values: { [date]: [1] } },
      { code: "http://loinc.org|85354-9", shape: "components", components: [{ code: "http://loinc.org|8480-6", shape: "quantity", unit: "kPa" }], values: { [date]: [16] } },
      { code: "http://loinc.org|85354-9", shape: "quantity", unit: "mm[Hg]", values: { [date]: 120 } },
      { code: "http://loinc.org|8867-4", shape: "quantity", unit: "{beats}/min", values: { [date]: 60 } },
      { code: "http://loinc.org|29463-7", shape: "components", components: [{ code: "urn:x|a", shape: "quantity", unit: "stone" }], values: { [date]: [11] } },
      { code: "urn:x|r", shape: "components", components: Array.from({ length: 17 }, (_, j) => ({ code: `urn:x|c${j}`, shape: "boolean" })), values: { [date]: [true] } },
    ])]),
    () => (x.answers = [...(x.answers ?? []), r.pick([{ question: "missed-periods-3-months", date, value: 4 }, { question: "favourite-colour", date, value: 1 }, { question: "period-in-last-year", date, value: "maybe" }, { question: "age-at-menarche", date: "1999-12-31", value: 12 }, { question: "age-at-menarche", date, value: "12" }])]),
    () => (x.custom = [...(x.custom ?? []), { code: r.pick(["http://loinc.org|8867-4", "http://loinc.org|72514-3", "urn:x|ok"]), shape: r.pick(["quantity", "text"]), unit: r.pick(["mg", "m g", ""]), values: { [date]: r.pick([1, 10 ** 9, 0.1234567]) } }]),
    () => (x.labels = { ...x.labels, [r.pick(["25064002", "http://loinc.org|8659-5", "urn:x|unused"])]: r.pick(["ok", " padded", "x".repeat(201)]) }),
    () => (x.bleeding["2026-02-30"] = "light"),
    () => (x.bleeding[addDays(start, MAX_DAYS + 1)] = "light"),
    () => (x.patient = r.pick([
      { family: " Rivera" }, { family: "x".repeat(65) }, { given: ["A", "B", "C", "D"] }, { given: "Sam" }, { birthDate: "1899" },
      { birthDate: "2151-01-01" }, { birthDate: "1994-13" }, { birthDate: "1994-02-30" }, { nickname: "S" }, [], "Sam", { family: "" },
      { family: "Rivera", given: ["Sam"], birthDate: "1994-02-09" }, { given: [] }, {},
    ])),
  ];
  r.pick(bads)();
  return x;
}
