/**
 * to-bundle.ts — the FHIR R4 representation of a cycle-year model.
 *
 *   toBundle(model)   → the exact Bundle a codec must emit (plain JSON object)
 *   stringify(bundle) → its canonical byte form (minified, fixed key order)
 *   fromBundle(b)     → the model back (throws on anything toBundle cannot produce)
 *
 * fromBundle(toBundle(m)) deep-equals normalize(m) for every valid m. See MAPPING.md.
 *
 * Every per-day Observation except BBT and bleeding/flow is rendered by one of
 * three shape renderers (boolean, coded, quantity) shared by built-ins and custom
 * series: a built-in is a pre-declared, cheaper spelling of a custom series.
 * Medications are MedicationStatements, procedures Procedures, reported
 * conditions Conditions, and the source application one Device.
 */
import {
  BLEEDING, CODED_SERIES, FLOW_VALUE, INTERVAL_CODE, LEVELS, LEVEL_NAMES, OBS, PROCEDURE, PROCEDURE_CODE, SYS,
  VITAL_SIGNS, BUILTIN_CONCEPTS, R4_VITAL_SIGN_CODES, addDays, conceptKey, dayDiff, emptyModel, errors, normalize, parseConcept,
  COVERAGE_COMPONENT, COVERAGE_SERIES, COVERAGE_VALUE, QUESTIONS, QUESTION_NAMES, coverageSeriesKey, isCodedQuestion, answerKey, answerNames,
  type Bbt, type Bleeding, type Code, type ConceptKey, type CustomSeries, type CycleYear, type Interval, type Procedure, type Question, type SkinTemp,
} from "./model.ts";

type Json = any;
/** Every fact's subject: the Patient at resource:0. */
export const SUBJECT = { reference: "resource:0" };
/** The Bundle tag of a reduced card (R4 v3-ObservationValue: "some information has been removed"). */
export const SUBSETTED = { system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" };
/** The source application's Device, when the card names one: always resource:1. */
export const DEVICE_REF = { reference: "resource:1" };

/** The Device for a source application. */
export function deviceResource(src: NonNullable<CycleYear["source"]>): Json {
  return { resourceType: "Device", deviceName: [{ name: src.name, type: "user-friendly-name" }], ...(src.version != null ? { version: [{ value: src.version }] } : {}) };
}

/**
 * The Patient entry. With identity: name and/or birthDate, no id. Without: the
 * least assertive Patient that is valid R4, {"resourceType":"Patient","id":"0"}
 * (an empty Patient fails bdl-5; the id "0" asserts nothing clinical). See MAPPING.md §1.
 */
export function patientResource(p: CycleYear["patient"]): Json {
  if (!p) return { resourceType: "Patient", id: "0" };
  const name = p.family || p.given?.length ? [{ ...(p.family ? { family: p.family } : {}), ...(p.given?.length ? { given: p.given } : {}) }] : undefined;
  return { resourceType: "Patient", ...(name ? { name } : {}), ...(p.birthDate ? { birthDate: p.birthDate } : {}) };
}

const key = (c: Code) => conceptKey(c.system, c.code);
/**
 * Entry order: Patient; Device (if any); window; conditions; coverage statements;
 * procedures dated before the window; then dated entries by (day, rank, sub-rank).
 */
export const RANK = {
  procedure: 1, interval: 2, answer: 3, bleeding: 4, flow: 5, volume: 6, pain: 7, symptom: 8, bbt: 9, skinTemp: 10,
  mucus: 11, ovulationTest: 12, progesteroneTest: 13, pregnancyTest: 14, sex: 15, mood: 16, energy: 17, sleep: 18, pill: 19,
  medication: 20, custom: 21,
} as const;
const skinTempCode = (t: SkinTemp) => (t.kind === "deviation" ? OBS.skinTempDeviation : OBS.skinTempAbsolute);

/* ------------------------------------------------------------------ */
/* toBundle                                                            */
/* ------------------------------------------------------------------ */

export function toBundle(model: CycleYear): Json {
  const errs = errors(model);
  if (errs.length) throw new Error(`invalid model: ${errs.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  const m = normalize(model);
  const date = (d: number) => addDays(m.start, d);
  /** A Coding for a concept key; guide-fixed displays for built-in codes, labels for escapes. */
  const coding = (k: ConceptKey, fixedDisplay?: string) => {
    const { system, code } = parseConcept(k);
    const display = fixedDisplay ?? m.labels[k];
    return display ? { system, code, display } : { system, code };
  };
  const cc = (k: ConceptKey, fixedDisplay?: string) => ({ coding: [coding(k, fixedDisplay)] });
  const ccOf = (c: Code) => cc(key(c), c.display);
  const device = m.source ? { device: DEVICE_REF } : {};
  const obs = (code: Json, effective: Json, value: Json, extra: Json = {}) =>
    ({ resourceType: "Observation", status: "final", ...(extra.category ? { category: extra.category } : {}), code, subject: SUBJECT, ...effective, ...value, ...device, ...(extra.component ? { component: extra.component } : {}) });
  const onDay = (d: number) => ({ effectiveDateTime: date(d) });
  const qty = (value: number, unit: string) => ({ valueQuantity: { value, unit, system: SYS.ucum, code: unit } });
  // the three shape renderers
  const booleanFact = (code: Json, d: number, v: boolean) => obs(code, onDay(d), { valueBoolean: v });
  const codedFact = (code: Json, d: number, v: ConceptKey) => obs(code, onDay(d), { valueCodeableConcept: cc(v) });
  const quantityFact = (code: Json, d: number, v: number, unit: string, scale: number) => obs(code, onDay(d), qty(v / 10 ** scale, unit));

  const items: { day: number; rank: number; sub: number; res: Json }[] = [];
  const push = (day: number, rank: number, sub: number, res: Json) => items.push({ day, rank, sub, res });

  const procedure = (p: Procedure) =>
    ({ resourceType: "Procedure", status: "completed", code: cc("kind" in p ? PROCEDURE_CODE[p.kind] : p.code), subject: SUBJECT, performedDateTime: p.date });
  const prior: Json[] = [];
  m.procedures.forEach((p, i) => {
    if (p.date < m.start) prior.push(procedure(p));
    else push(dayDiff(m.start, p.date), RANK.procedure, i, procedure(p));
  });
  m.answers.forEach((a, i) => {
    const q = QUESTIONS[a.question];
    const value = isCodedQuestion(a.question)
      ? { valueCodeableConcept: cc(typeof a.value === "string" && answerNames(a.question).includes(a.value) ? answerKey(a.question, a.value)! : String(a.value)) }
      : qty(a.value as number, (q as any).unit);
    push(a.day, RANK.answer, i, obs(cc(q.code), onDay(a.day), value));
  });
  m.intervals.forEach((iv, i) => {
    const { code, value } = "kind" in iv ? INTERVAL_CODE[iv.kind] : iv;
    push(iv.start, RANK.interval, i, obs(cc(code), { effectivePeriod: { start: date(iv.start), end: date(iv.end) } }, { valueCodeableConcept: cc(value) }));
  });
  for (let d = 0; d < m.days; d++) {
    const b = m.bleeding[d];
    if (b != null) {
      push(d, RANK.bleeding, 0, booleanFact(ccOf(OBS.bleeding), d, b !== "no-bleeding" && b !== "flow-none"));
      if (FLOW_VALUE[b]) push(d, RANK.flow, 0, codedFact(ccOf(OBS.flow), d, FLOW_VALUE[b]));
    }
    if (m.volume[d] != null) push(d, RANK.volume, 0, quantityFact(ccOf(OBS.volume), d, m.volume[d]!, "mL", 0));
    if (m.pain[d] != null) push(d, RANK.pain, 0, quantityFact(ccOf(OBS.pain), d, m.pain[d]!, "{score}", 0));
    m.symptoms[d].forEach((id, j) => push(d, RANK.symptom, j, codedFact(ccOf(OBS.symptom), d, id)));
    const t = m.bbt?.values[d];
    if (m.bbt && t != null) {
      const eff = m.bbt.time ? { effectiveDateTime: `${date(d)}T${m.bbt.time}:00${m.bbt.offset}` } : onDay(d);
      push(d, RANK.bbt, 0, obs(ccOf(OBS.bbt), eff, qty(t / 100, m.bbt.unit), { category: [ccOf(VITAL_SIGNS)] }));
    }
    const st = m.skinTemp?.values[d];
    if (m.skinTemp && st != null) push(d, RANK.skinTemp, 0, obs(ccOf(skinTempCode(m.skinTemp)), onDay(d), qty(st / 100, m.skinTemp.unit)));
    for (const s of CODED_SERIES) {
      const v = m[s][d];
      if (v == null) continue;
      const li = (LEVEL_NAMES[s] as readonly string[]).indexOf(v);
      push(d, RANK[s], 0, codedFact(ccOf(OBS[s]), d, li >= 0 ? LEVELS[s][li] : v));
    }
    if (m.sleep[d] != null) push(d, RANK.sleep, 0, quantityFact(ccOf(OBS.sleep), d, m.sleep[d]!, "min", 0));
    if (m.pill[d] != null) push(d, RANK.pill, 0, booleanFact(ccOf(OBS.pill), d, m.pill[d] === "taken"));
    m.medications[d].forEach((e, j) => push(d, RANK.medication, j, {
      resourceType: "MedicationStatement", status: e.status === "taken" ? "completed" : "not-taken",
      medicationCodeableConcept: cc(e.code), subject: SUBJECT, effectiveDateTime: date(d),
    }));
    m.custom.forEach((c, i) => {
      const code = cc(c.code);
      // a vital-sign code: the R4 vital-signs category (MAPPING.md §1)
      const ex = R4_VITAL_SIGN_CODES.has(c.code) ? { category: [ccOf(VITAL_SIGNS)] } : {};
      if (c.shape === "boolean") { const v = c.values[d]; if (v != null) push(d, RANK.custom, i * 100, obs(code, onDay(d), { valueBoolean: v }, ex)); }
      else if (c.shape === "coded") c.values[d].forEach((v, j) => push(d, RANK.custom, i * 100 + j, obs(code, onDay(d), { valueCodeableConcept: cc(v) }, ex)));
      else if (c.shape === "quantity") { const v = c.values[d]; if (v != null) push(d, RANK.custom, i * 100, obs(code, onDay(d), qty(v / 10 ** c.scale, c.unit), ex)); }
      else {
        const r = c.values[d];
        if (r == null) return;
        const component = c.components.flatMap((k, j) => {
          const v = r[j];
          if (v == null) return [];
          const value = k.shape === "boolean" ? { valueBoolean: v } : k.shape === "coded" ? { valueCodeableConcept: cc(v as string) } : qty((v as number) / 10 ** k.scale, k.unit);
          return [{ code: cc(k.code), ...value }];
        });
        push(d, RANK.custom, i * 100, obs(code, onDay(d), {}, { ...ex, component }));
      }
    });
  }
  items.sort((a, b) => a.day - b.day || a.rank - b.rank || a.sub - b.sub);
  const conditions = m.conditions.map((c) => ({
    resourceType: "Condition",
    ...(c.status ? { clinicalStatus: { coding: [{ system: SYS.conditionClinical, code: c.status }] } } : {}),
    code: cc(c.code), subject: SUBJECT, ...(c.onset ? { onsetDateTime: c.onset } : {}), asserter: SUBJECT,
  }));
  const seriesKey = (series: string) => (series === "skinTemp" && m.skinTemp?.kind === "absolute" ? key(OBS.skinTempAbsolute) : coverageSeriesKey(series));
  const coverage = m.coverage.map((c) => obs(ccOf(OBS.coverage), { effectivePeriod: { start: date(c.start), end: date(c.end) } },
    { valueCodeableConcept: cc(COVERAGE_VALUE[c.status]) }, { component: [{ code: ccOf(COVERAGE_COMPONENT), valueCodeableConcept: cc(seriesKey(c.series)) }] }));
  const resources = [
    patientResource(m.patient), ...(m.source ? [deviceResource(m.source)] : []),
    obs(ccOf(OBS.window), { effectivePeriod: { start: m.start, end: date(m.days - 1) } }, {}),
    ...conditions, ...coverage, ...prior, ...items.map((x) => x.res),
  ];
  const bundle = { resourceType: "Bundle", ...(m.reduced ? { meta: { tag: [SUBSETTED] } } : {}), type: "collection", entry: resources.map((resource, i) => ({ fullUrl: `resource:${i}`, resource })) };
  return bundle;
}

/* ------------------------------------------------------------------ */
/* Canonical serialization                                             */
/* ------------------------------------------------------------------ */

/**
 * The only keys a cycle-year Bundle contains, in canonical order: FHIR's element
 * order for Bundle, entry, Patient, HumanName, Device (deviceName, version),
 * Observation (incl. component), MedicationStatement, Procedure, Condition,
 * CodeableConcept, Coding, Quantity, Period and Reference, merged into one list
 * without conflict.
 */
export const KEY_ORDER = [
  "resourceType", "id", "meta", "tag", "name", "type", "entry", "fullUrl", "resource", "deviceName", "version",
  "status", "clinicalStatus", "category", "coding", "value", "unit", "system", "code", "display",
  "medicationCodeableConcept", "subject", "reference",
  "effectiveDateTime", "effectivePeriod", "start", "end", "performedDateTime", "onsetDateTime",
  "valueBoolean", "valueCodeableConcept", "valueQuantity", "device", "component", "asserter",
  "family", "given", "birthDate",
];
const KEY_RANK = new Map(KEY_ORDER.map((k, i) => [k, i]));

/** Canonical form: minified JSON, keys in KEY_ORDER, numbers in ECMAScript shortest form, JSON.stringify string escaping. */
export function stringify(v: Json): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") { if (!Number.isFinite(v)) throw new Error("non-finite number"); return JSON.stringify(v); }
  if (Array.isArray(v)) return `[${v.map(stringify).join(",")}]`;
  const keys = Object.keys(v).filter((k) => v[k] !== undefined);
  for (const k of keys) if (!KEY_RANK.has(k)) throw new Error(`key ${k} is not part of the canonical form`);
  keys.sort((a, b) => KEY_RANK.get(a)! - KEY_RANK.get(b)!);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stringify(v[k])}`).join(",")}}`;
}

/* ------------------------------------------------------------------ */
/* fromBundle                                                          */
/* ------------------------------------------------------------------ */

/**
 * Displays the guide's profiles fix by pattern on Observation.code. They are
 * required there and only there: the same concepts used anywhere else (as an
 * escape value, a custom code) are built-in concepts and carry no display.
 */
const GUIDE_CODE_DISPLAY = new Map<string, string>(
  Object.values(OBS).filter((c: Code) => c.display).map((c: Code) => [key(c), c.display!]));

/** Inverse of toBundle; accepts any entry order. Throws on anything outside the mapping. */
export function fromBundle(bundle: Json): CycleYear {
  if (bundle?.resourceType !== "Bundle" || bundle.type !== "collection") throw new Error("not a collection Bundle");
  if (bundle.meta !== undefined && JSON.stringify(bundle.meta) !== JSON.stringify({ tag: [SUBSETTED] })) throw new Error("Bundle.meta other than the SUBSETTED tag");
  const res: Json[] = (bundle.entry ?? []).map((e: Json) => e.resource);
  const labels: Record<string, string> = {};
  /** The concept key of a one-coding CodeableConcept; checks and records its display. */
  const cKey = (cc: Json, asObservationCode = false): ConceptKey => {
    if (cc?.coding?.length !== 1) throw new Error("expected exactly one coding");
    const { system, code, display } = cc.coding[0];
    const k = conceptKey(system, code);
    const fixed = asObservationCode ? GUIDE_CODE_DISPLAY.get(k) : undefined;
    if (fixed != null) { if (display !== fixed) throw new Error(`${k} must carry display "${fixed}"`); }
    else if (display != null) {
      if (BUILTIN_CONCEPTS.has(k)) throw new Error(`built-in concept ${k} carries a display`);
      if (labels[k] != null && labels[k] !== display) throw new Error(`${k} carries two different displays`);
      labels[k] = display;
    }
    return k;
  };
  const isCode = (r: Json, c: Code) => cKey(r.code, true) === key(c);
  const pat = res[0];
  if (pat?.resourceType !== "Patient" || bundle.entry[0].fullUrl !== "resource:0") throw new Error("resource:0 must be the Patient");
  for (const k of Object.keys(pat)) if (!["resourceType", "id", "name", "birthDate"].includes(k)) throw new Error(`Patient.${k} is not carried`);
  let next = 1;
  const dev = res[1]?.resourceType === "Device" ? res[1] : null;
  if (dev) {
    if (bundle.entry[1].fullUrl !== "resource:1") throw new Error("the Device must be resource:1");
    for (const k of Object.keys(dev)) if (!["resourceType", "deviceName", "version"].includes(k)) throw new Error(`Device.${k} is not carried`);
    if (dev.deviceName?.length !== 1 || dev.deviceName[0].type !== "user-friendly-name" || typeof dev.deviceName[0].name !== "string") throw new Error("Device needs one user-friendly deviceName");
    if (dev.version != null && (dev.version.length !== 1 || typeof dev.version[0].value !== "string")) throw new Error("Device.version must be one value");
    next = 2;
  }
  const win = res.find((r) => r?.resourceType === "Observation" && isCode(r, OBS.window));
  if (!win) throw new Error("no tracking-window Observation");
  const start: string = win.effectivePeriod.start;
  const days = dayDiff(start, win.effectivePeriod.end) + 1;
  const m = emptyModel(start, days);
  if (dev) m.source = { name: dev.deviceName[0].name, ...(dev.version ? { version: dev.version[0].value } : {}) };
  // skin temperature's two codes are left as concepts here; normalize() names the one this card uses "skinTemp"
  const coverageSeriesOfKey = new Map<string, string>(COVERAGE_SERIES.filter((sr) => sr !== "skinTemp").map((sr) => [coverageSeriesKey(sr), sr] as [string, string]));
  const questionOfCode = new Map<string, Question>(QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]));
  const dayOf = (s: string) => {
    const d = dayDiff(start, String(s).slice(0, 10));
    if (!(d >= 0 && d < days)) throw new Error(`date ${s} outside the window`);
    return d;
  };
  const boolSeen: (boolean | null)[] = Array(days).fill(null);
  const flowSeen: (string | null)[] = Array(days).fill(null);
  let bbt: Bbt | null = null;
  const custom = new Map<ConceptKey, { shape: string; unit?: string; vals: Map<number, any>; comps?: Map<ConceptKey, { shape: string; unit?: string; vals: Map<number, any> }> }>();
  const builtinOf = new Map<ConceptKey, string>(Object.entries(OBS).map(([n, c]) => [key(c), n]));
  const procByCode = new Map<ConceptKey, (typeof PROCEDURE)[number]>(PROCEDURE.map((k) => [PROCEDURE_CODE[k], k]));
  const ivByPair = new Map(Object.entries(INTERVAL_CODE).map(([k, v]) => [`${v.code} ${v.value}`, k]));

  if (pat.id !== undefined) {
    if (pat.id !== "0" || pat.name || pat.birthDate) throw new Error('the Patient carries id "0" exactly when it has no name and no birthDate');
  } else {
    if (!pat.name && !pat.birthDate) throw new Error("an identity-free Patient must be {resourceType, id: \"0\"}");
    if (pat.name && (pat.name.length !== 1 || !(pat.name[0].family || pat.name[0].given))) throw new Error("Patient.name must be one HumanName with family and/or given");
    m.patient = { ...(pat.name?.[0]?.family ? { family: pat.name[0].family } : {}), ...(pat.name?.[0]?.given ? { given: pat.name[0].given } : {}), ...(pat.birthDate ? { birthDate: pat.birthDate } : {}) };
  }
  for (const r of res.slice(next)) {
    if (r === win) continue;
    if (JSON.stringify(r?.subject) !== JSON.stringify(SUBJECT)) throw new Error(`${r?.resourceType} without subject resource:0`);
    if (r?.resourceType === "Observation" && JSON.stringify(r.device) !== JSON.stringify(dev ? DEVICE_REF : undefined)) throw new Error("Observation.device must reference the Device exactly when the card has one");
    if (r?.resourceType === "Condition") {
      if (JSON.stringify(r.asserter) !== JSON.stringify(SUBJECT)) throw new Error("Condition.asserter must be the Patient");
      const status = r.clinicalStatus ? r.clinicalStatus.coding?.[0]?.code : undefined;
      if (r.clinicalStatus && (r.clinicalStatus.coding?.length !== 1 || r.clinicalStatus.coding[0].system !== SYS.conditionClinical || !["active", "resolved"].includes(status))) throw new Error("unsupported Condition.clinicalStatus");
      m.conditions.push({ code: cKey(r.code), ...(status ? { status } : {}), ...(r.onsetDateTime ? { onset: r.onsetDateTime } : {}) });
      continue;
    }
    if (r?.resourceType === "Procedure") {
      if (r.status !== "completed") throw new Error("Procedure status must be completed");
      const v = cKey(r.code); const kind = procByCode.get(v);
      const pd = String(r.performedDateTime);
      if (pd >= start) dayOf(pd); // inside the window: must be a day in it
      m.procedures.push(kind ? { kind, date: pd } as Procedure : { code: v, date: pd });
      continue;
    }
    if (r?.resourceType === "MedicationStatement") {
      const status = r.status === "completed" ? "taken" : r.status === "not-taken" ? "not-taken" : null;
      if (!status) throw new Error(`MedicationStatement status ${r.status}`);
      m.medications[dayOf(r.effectiveDateTime)].push({ code: cKey(r.medicationCodeableConcept), status });
      continue;
    }
    if (r?.resourceType !== "Observation" || r.status !== "final") throw new Error(`unexpected ${r?.resourceType}`);
    const code = cKey(r.code, true);
    const name = builtinOf.get(code);
    if (name === "coverage") {
      const status = (Object.keys(COVERAGE_VALUE) as (keyof typeof COVERAGE_VALUE)[]).find((k) => COVERAGE_VALUE[k] === cKey(r.valueCodeableConcept));
      if (!status || r.component?.length !== 1 || cKey(r.component[0].code) !== key(COVERAGE_COMPONENT)) throw new Error("malformed coverage statement");
      const sk = cKey(r.component[0].valueCodeableConcept);
      m.coverage.push({ series: coverageSeriesOfKey.get(sk) ?? sk, start: dayOf(r.effectivePeriod.start), end: dayOf(r.effectivePeriod.end), status });
      continue;
    }
    const vital = name === "bbt" || (!name && R4_VITAL_SIGN_CODES.has(code));
    if (JSON.stringify(r.category) !== JSON.stringify(vital ? [{ coding: [{ system: VITAL_SIGNS.system, code: VITAL_SIGNS.code, display: VITAL_SIGNS.display }] }] : undefined))
      throw new Error(`${code}: category vital-signs exactly on BBT and vital-sign custom series`);
    if (r.component && (name || r.effectivePeriod)) throw new Error("component only on coverage statements and custom readings");
    if (r.effectivePeriod) {
      const value = cKey(r.valueCodeableConcept);
      const kind = ivByPair.get(`${code} ${value}`);
      const iv: Interval = kind ? { kind: kind as any, start: dayOf(r.effectivePeriod.start), end: dayOf(r.effectivePeriod.end) }
        : { code, value, start: dayOf(r.effectivePeriod.start), end: dayOf(r.effectivePeriod.end) };
      m.intervals.push(iv);
      continue;
    }
    const d = dayOf(r.effectiveDateTime);
    const once = (arr: any[], v: any, what: string) => { if (arr[d] != null) throw new Error(`two ${what} facts on ${r.effectiveDateTime}`); arr[d] = v; };
    const valueKey = () => cKey(r.valueCodeableConcept);
    const question = questionOfCode.get(code);
    if (question) {
      if (isCodedQuestion(question)) {
        const v = valueKey();
        m.answers.push({ question, day: d, value: answerNames(question).find((a) => answerKey(question, a) === v) ?? v });
      } else {
        if (r.valueQuantity?.code !== (QUESTIONS[question] as any).unit || r.valueQuantity.unit !== r.valueQuantity.code) throw new Error(`answer to ${question} with unit ${r.valueQuantity?.code}`);
        m.answers.push({ question, day: d, value: r.valueQuantity.value });
      }
      continue;
    }
    if (name === "bleeding") { if (typeof r.valueBoolean !== "boolean") throw new Error("bleeding without valueBoolean"); once(boolSeen, r.valueBoolean, "bleeding"); }
    else if (name === "flow") { const v = valueKey(); const f = Object.keys(FLOW_VALUE).find((x) => FLOW_VALUE[x] === v); if (!f) throw new Error(`unknown flow ${v}`); once(flowSeen, f, "flow"); }
    else if (name === "pain") once(m.pain, r.valueQuantity.value, "pain");
    else if (name === "symptom") m.symptoms[d].push(valueKey());
    else if (name === "sleep") once(m.sleep, r.valueQuantity.value, "sleep");
    else if (name === "volume") once(m.volume, r.valueQuantity.value, "volume");
    else if (name === "skinTempDeviation" || name === "skinTempAbsolute") {
      const kind = name === "skinTempDeviation" ? "deviation" : "absolute", unit = r.valueQuantity.code;
      if (!m.skinTemp) m.skinTemp = { kind, unit, values: Array(days).fill(null) };
      else if (m.skinTemp.kind !== kind || m.skinTemp.unit !== unit) throw new Error("skin temperature readings disagree on kind or unit");
      if (m.skinTemp.values[d] != null) throw new Error("two skin temperature readings on one day");
      m.skinTemp.values[d] = Math.round(r.valueQuantity.value * 100);
    }
    else if (name === "pill") { if (typeof r.valueBoolean !== "boolean") throw new Error("pill log without valueBoolean"); once(m.pill, r.valueBoolean ? "taken" : "missed", "pill log"); }
    else if (name === "bbt") {
      const unit = r.valueQuantity.code, t = String(r.effectiveDateTime);
      const time = t.length > 10 ? t.slice(11, 16) : null, offset = t.length > 10 ? t.slice(19) : null;
      if (!bbt) bbt = { unit, time, offset, values: Array(days).fill(null) };
      else if (bbt.unit !== unit || bbt.time !== time || bbt.offset !== offset) throw new Error("BBT readings disagree on unit or time");
      if (bbt.values[d] != null) throw new Error("two BBT readings on one day");
      bbt.values[d] = Math.round(r.valueQuantity.value * 100);
    } else if (name && (CODED_SERIES as string[]).includes(name)) {
      const v = valueKey();
      const s = name as (typeof CODED_SERIES)[number];
      const li = (LEVELS[s] as readonly string[]).indexOf(v);
      once((m as any)[s], li >= 0 ? LEVEL_NAMES[s][li] : v, s);
    } else if (name) throw new Error(`${code} cannot appear as a dated fact`);
    else {
      // custom series
      const valueShape = (x: Json) => ("valueBoolean" in x ? "boolean" : "valueCodeableConcept" in x ? "coded" : "valueQuantity" in x ? "quantity" : null);
      const valueOf = (x: Json, sh: string) => (sh === "boolean" ? x.valueBoolean : sh === "coded" ? cKey(x.valueCodeableConcept) : x.valueQuantity.value);
      const ucumOk = (q: Json) => q.unit === q.code && q.system === SYS.ucum;
      if (r.component) {
        if (valueShape(r) || !Array.isArray(r.component) || !r.component.length) throw new Error(`custom reading ${code} with components and a value of its own`);
        let c = custom.get(code);
        if (!c) { c = { shape: "components", vals: new Map(), comps: new Map() }; custom.set(code, c); }
        if (c.shape !== "components" || c.vals.has(d)) throw new Error(`custom series ${code} mixes value types, or two readings on one day`);
        c.vals.set(d, true);
        for (const x of r.component) {
          const kc = cKey(x.code), sh = valueShape(x);
          if (!sh) throw new Error(`component ${kc} of ${code} without a supported value`);
          let k = c.comps!.get(kc);
          if (!k) { k = { shape: sh, unit: x.valueQuantity?.code, vals: new Map() }; c.comps!.set(kc, k); }
          if (k.shape !== sh || (sh === "quantity" && (k.unit !== x.valueQuantity.code || !ucumOk(x.valueQuantity))) || k.vals.has(d)) throw new Error(`component ${kc} of ${code} mixes value types or units, or repeats`);
          k.vals.set(d, valueOf(x, sh));
        }
        continue;
      }
      const shape = valueShape(r);
      if (!shape) throw new Error(`custom fact ${code} without a supported value`);
      let c = custom.get(code);
      if (!c) { c = { shape, unit: r.valueQuantity?.code, vals: new Map() }; custom.set(code, c); }
      if (c.shape !== shape || (shape === "quantity" && (c.unit !== r.valueQuantity.code || r.valueQuantity.unit !== r.valueQuantity.code || r.valueQuantity.system !== SYS.ucum)))
        throw new Error(`custom series ${code} mixes value types or units`);
      if (shape === "coded") c.vals.set(d, [...(c.vals.get(d) ?? []), valueKey()]);
      else { if (c.vals.has(d)) throw new Error(`two ${code} facts on one day`); c.vals.set(d, shape === "boolean" ? r.valueBoolean : r.valueQuantity.value); }
    }
  }

  for (let d = 0; d < days; d++) {
    const b = boolSeen[d], f = flowSeen[d];
    if (b == null && f == null) continue;
    if (b == null) throw new Error(`flow without Layer 0 bleeding fact on day ${d}`);
    let s: Bleeding;
    if (f == null) s = b ? "bleeding" : "no-bleeding";
    else if (f === "flow-none") { if (b) throw new Error(`bleeding=true with flow-none on day ${d}`); s = "flow-none"; }
    else { if (!b) throw new Error(`bleeding=false with flow ${f} on day ${d}`); s = f as Bleeding; }
    if (!BLEEDING.includes(s)) throw new Error("bad bleeding state");
    m.bleeding[d] = s;
  }
  m.bbt = bbt;
  const decimals = (x: number) => { const s = String(x); if (/e/i.test(s)) throw new Error(`quantity ${s} in exponent form`); return (s.split(".")[1] ?? "").length; };
  for (const [code, c] of custom) {
    if (c.shape === "components") {
      const ks = [...c.comps!.entries()];
      const components = ks.map(([kc, k]) => (k.shape === "quantity" ? { code: kc, shape: "quantity" as const, unit: k.unit!, scale: Math.max(0, ...[...k.vals.values()].map(decimals)) } : { code: kc, shape: k.shape as "boolean" | "coded" }));
      const values = Array.from({ length: days }, (_, d) => (c.vals.has(d) ? components.map((k, j) => {
        const v = ks[j][1].vals.get(d);
        return v == null ? null : k.shape === "quantity" ? Math.round(v * 10 ** k.scale) : v;
      }) : null));
      m.custom.push({ code, shape: "components", components, values });
    } else if (c.shape === "boolean") m.custom.push({ code, shape: "boolean", values: Array.from({ length: days }, (_, d) => c.vals.get(d) ?? null) });
    else if (c.shape === "coded") m.custom.push({ code, shape: "coded", values: Array.from({ length: days }, (_, d) => c.vals.get(d) ?? []) });
    else {
      const scale = Math.max(0, ...[...c.vals.values()].map(decimals));
      m.custom.push({ code, shape: "quantity", unit: c.unit!, scale, values: Array.from({ length: days }, (_, d) => (c.vals.has(d) ? Math.round(c.vals.get(d) * 10 ** scale) : null)) });
    }
  }
  m.labels = labels;
  m.reduced = bundle.meta !== undefined;
  return normalize(m);
}

/** Facts in a Bundle by Observation.code key (for reports and tests). */
export function factsByCode(bundle: Json): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of bundle.entry) { const c = e.resource.code.coding[0]; const k = conceptKey(c.system, c.code); out.set(k, (out.get(k) ?? 0) + 1); }
  return out;
}
