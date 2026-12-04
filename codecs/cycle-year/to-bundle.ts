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
  EXCLUDE_REASON, EXCLUDED_COMP, EXCLUDE_REASON_COMP, EXCLUDE_REASON_KEY, EXCLUDE_REASON_BY_KEY,
  dayEntries, tempDayEntries, type DayEntry, type ComponentValue, type NormTempEntry,
  type Bbt, type Bleeding, type Code, type ConceptKey, type CustomSeries, type CycleYear, type Interval, type MedDose, type Procedure, type Question, type SkinTemp,
} from "./model.ts";

type Json = any;
/** Every fact's subject: the Patient at resource:0 (toBundle writes a fresh copy into each fact). */
export const SUBJECT = { reference: "resource:0" };
/** A FHIR date, with a time of day ("HH:MM[:SS]±HH:MM") when there is one: seconds are always written. */
export function stamp(date: string, time?: string | null): string {
  return time ? `${date}T${time.length === 11 ? time.slice(0, 5) + ":00" : time.slice(0, 8)}${time.slice(-6)}` : date;
}
/** The inverse of `stamp`: [date, time or null]; throws on any other dateTime spelling. */
export function unstamp(s: string): [string, string | null] {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return [s, null];
  const x = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):(\d{2})([+-]\d{2}:\d{2})$/.exec(s);
  if (!x) throw new Error(`dateTime ${s} is neither a date nor date, time and offset`);
  return [x[1], x[3] === "00" ? x[2] + x[4] : `${x[2]}:${x[3]}${x[4]}`];
}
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
  /** A Coding for a concept key; the fixed displays of built-in Observation codes, labels for escapes. */
  const coding = (k: ConceptKey, fixedDisplay?: string) => {
    const { system, code } = parseConcept(k);
    const display = fixedDisplay ?? m.labels[k];
    return display ? { system, code, display } : { system, code };
  };
  const cc = (k: ConceptKey, fixedDisplay?: string) => ({ coding: [coding(k, fixedDisplay)] });
  const ccOf = (c: Code) => cc(key(c), c.display);
  // fresh reference objects in every fact, so that a caller editing one edits only that fact
  const subject = () => ({ ...SUBJECT });
  const device = m.source ? { device: { ...DEVICE_REF } } : {};
  const obs = (code: Json, effective: Json, value: Json, extra: Json = {}) =>
    ({ resourceType: "Observation", status: "final", ...(extra.category ? { category: extra.category } : {}), code, subject: subject(), ...effective, ...value, ...structuredClone(device), ...(extra.component ? { component: extra.component } : {}) });
  /** effectiveDateTime of an entry on day d: the date, with the entry's time of day when it has one. */
  const onDay = (d: number, e: DayEntry) => ({ effectiveDateTime: stamp(date(d), e.time) });
  const qty = (value: number, unit: string) => ({ valueQuantity: { value, unit, system: SYS.ucum, code: unit } });
  // the three shape renderers
  const booleanFact = (code: Json, eff: Json, v: boolean) => obs(code, eff, { valueBoolean: v });
  const codedFact = (code: Json, eff: Json, v: ConceptKey) => obs(code, eff, { valueCodeableConcept: cc(v) });
  const quantityFact = (code: Json, eff: Json, v: number, unit: string, scale: number) => obs(code, eff, qty(v / 10 ** scale, unit));

  const items: { day: number; rank: number; sub: number; res: Json }[] = [];
  const push = (day: number, rank: number, sub: number, res: Json) => items.push({ day, rank, sub, res });

  const procedure = (p: Procedure) =>
    ({ resourceType: "Procedure", status: "completed", code: cc("kind" in p ? PROCEDURE_CODE[p.kind] : p.code), subject: subject(), performedDateTime: stamp(p.date, p.time) });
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
    push(a.day, RANK.answer, i, obs(cc(q.code), { effectiveDateTime: stamp(date(a.day), a.time) }, value));
  });
  m.intervals.forEach((iv, i) => {
    const { code, value } = "kind" in iv ? INTERVAL_CODE[iv.kind] : iv;
    push(iv.start, RANK.interval, i, obs(cc(code), { effectivePeriod: { start: date(iv.start), end: date(iv.end) } }, { valueCodeableConcept: cc(value) }));
  });
  // every entry of every per-day series, in canonical order within its day (sub-rank: position in the day)
  const E = (slot: unknown, set = false) => dayEntries(slot, set);
  for (let d = 0; d < m.days; d++) {
    E(m.bleeding[d]).forEach((e, j) => {
      const b = e.value as Bleeding;
      push(d, RANK.bleeding, 2 * j, booleanFact(ccOf(OBS.bleeding), onDay(d, e), b !== "no-bleeding" && b !== "flow-none"));
      if (FLOW_VALUE[b]) push(d, RANK.bleeding, 2 * j + 1, codedFact(ccOf(OBS.flow), onDay(d, e), FLOW_VALUE[b]));
    });
    E(m.volume[d]).forEach((e, j) => push(d, RANK.volume, j, quantityFact(ccOf(OBS.volume), onDay(d, e), e.value, "mL", 0)));
    E(m.pain[d]).forEach((e, j) => push(d, RANK.pain, j, quantityFact(ccOf(OBS.pain), onDay(d, e), e.value, "{score}", 0)));
    E(m.symptoms[d], true).forEach((e, j) => push(d, RANK.symptom, j, codedFact(ccOf(OBS.symptom), onDay(d, e), e.value)));
    const tempComp = (e: NormTempEntry) => {
      if (!e.excluded) return {};
      const comp: Json[] = [{ code: ccOf(EXCLUDED_COMP), valueBoolean: true }];
      if (e.excludeReason) {
        const rk = (EXCLUDE_REASON as readonly string[]).includes(e.excludeReason)
          ? EXCLUDE_REASON_KEY[e.excludeReason as (typeof EXCLUDE_REASON)[number]]
          : e.excludeReason;
        comp.push({ code: ccOf(EXCLUDE_REASON_COMP), valueCodeableConcept: cc(rk) });
      }
      return { component: comp };
    };
    if (m.bbt) {
      const unit = m.bbt.unit;
      tempDayEntries(m.bbt.values?.[d]).forEach((e, j) =>
        push(d, RANK.bbt, j, obs(ccOf(OBS.bbt), { effectiveDateTime: stamp(date(d), e.time) }, qty(e.value / 100, unit), tempComp(e))));
    }
    if (m.skinTemp) {
      const t = m.skinTemp;
      tempDayEntries(t.values?.[d]).forEach((e, j) =>
        push(d, RANK.skinTemp, j, obs(ccOf(skinTempCode(t)), { effectiveDateTime: stamp(date(d), e.time) }, qty(e.value / 100, t.unit), tempComp(e))));
    }
    for (const s of CODED_SERIES) E(m[s][d]).forEach((e, j) => {
      const li = (LEVEL_NAMES[s] as readonly string[]).indexOf(e.value);
      push(d, RANK[s], j, codedFact(ccOf(OBS[s]), onDay(d, e), li >= 0 ? LEVELS[s][li] : e.value));
    });
    E(m.sleep[d]).forEach((e, j) => push(d, RANK.sleep, j, quantityFact(ccOf(OBS.sleep), onDay(d, e), e.value, "min", 0)));
    E(m.pill[d]).forEach((e, j) => push(d, RANK.pill, j, booleanFact(ccOf(OBS.pill), onDay(d, e), e.value === "taken")));
    E(m.medications[d], true).forEach((e, j) => {
      const dose = e.value.dose as MedDose | null | undefined;
      const dosage = dose
        ? { dosage: [{ doseAndRate: [{ doseQuantity: { value: Number((dose.value / 10 ** dose.scale).toFixed(dose.scale)), unit: dose.unit, system: SYS.ucum, code: dose.unit } }] }] }
        : {};
      push(d, RANK.medication, j, {
        resourceType: "MedicationStatement", status: e.value.status === "taken" ? "completed" : "not-taken",
        medicationCodeableConcept: cc(e.value.code), subject: subject(), ...onDay(d, e), ...dosage,
      });
    });
    m.custom.forEach((c, i) => {
      const code = cc(c.code);
      // a vital-sign code: the R4 vital-signs category (MAPPING.md §1)
      const ex = R4_VITAL_SIGN_CODES.has(c.code) ? { category: [ccOf(VITAL_SIGNS)] } : {};
      E(c.values[d], c.shape === "coded").forEach((e, j) => {
        const sub = i * 100 + j;
        if (c.shape === "boolean") push(d, RANK.custom, sub, obs(code, onDay(d, e), { valueBoolean: e.value }, ex));
        else if (c.shape === "coded") push(d, RANK.custom, sub, obs(code, onDay(d, e), { valueCodeableConcept: cc(e.value) }, ex));
        else if (c.shape === "quantity") push(d, RANK.custom, sub, obs(code, onDay(d, e), qty(e.value / 10 ** c.scale, c.unit), ex));
        else {
          const r = e.value as ComponentValue[];
          const component = c.components.flatMap((k, jj) => {
            const v = r[jj];
            if (v == null) return [];
            const value = k.shape === "boolean" ? { valueBoolean: v } : k.shape === "coded" ? { valueCodeableConcept: cc(v as string) } : qty((v as number) / 10 ** k.scale, k.unit);
            return [{ code: cc(k.code), ...value }];
          });
          push(d, RANK.custom, sub, obs(code, onDay(d, e), {}, { ...ex, component }));
        }
      });
    });
  }
  items.sort((a, b) => a.day - b.day || a.rank - b.rank || a.sub - b.sub);
  const conditions = m.conditions.map((c) => ({
    resourceType: "Condition",
    ...(c.status ? { clinicalStatus: { coding: [{ system: SYS.conditionClinical, code: c.status }] } } : {}),
    code: cc(c.code), subject: subject(), ...(c.onset ? { onsetDateTime: c.onset } : {}), asserter: subject(),
  }));
  const seriesKey = (series: string) => (series === "skinTemp" && m.skinTemp?.kind === "absolute" ? key(OBS.skinTempAbsolute) : coverageSeriesKey(series));
  const coverage = m.coverage.map((c) => obs(ccOf(OBS.coverage), { effectivePeriod: { start: date(c.start), end: date(c.end) } },
    { valueCodeableConcept: cc(COVERAGE_VALUE[c.status]) }, { component: [{ code: ccOf(COVERAGE_COMPONENT), valueCodeableConcept: cc(seriesKey(c.series)) }] }));
  const resources = [
    patientResource(m.patient), ...(m.source ? [deviceResource(m.source)] : []),
    obs(ccOf(OBS.window), { effectivePeriod: { start: m.start, end: date(m.days - 1) } }, {}),
    ...conditions, ...coverage, ...prior, ...items.map((x) => x.res),
  ];
  const bundle = { resourceType: "Bundle", ...(m.reduced ? { meta: { tag: [{ ...SUBSETTED }] } } : {}), type: "collection", entry: resources.map((resource, i) => ({ fullUrl: `resource:${i}`, resource })) };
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
  "effectiveDateTime", "effectivePeriod", "start", "end", "dosage", "doseAndRate", "doseQuantity", "performedDateTime", "onsetDateTime",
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
 * The displays some built-in Observation codes carry (`OBS` entries with a display).
 * They appear on Observation.code and nowhere else: the same concepts used anywhere
 * else (an escape value, a custom code) carry no display.
 */
const OBS_CODE_DISPLAY = new Map<string, string>(
  Object.values(OBS).filter((c: Code) => c.display).map((c: Code) => [key(c), c.display!]));

/** The canonical URL of a cycle-year profile (profiles/shapes.ts SD_URL). */
export const PROFILE_URL = (name: string) => `https://joshuamandel.com/shc2-poc/StructureDefinition/cycle-year-${name}`;
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const OBS_NAME = new Map<string, string>(Object.entries(OBS).map(([n, c]) => [key(c), n]));
const QUESTION_OF = new Map<string, string>(QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]));
/** The profile a resource of a cycle-year Bundle conforms to (by type, code and value), as profiles/shapes.ts names them. */
export function profileNameOf(r: Json): string | null {
  switch (r?.resourceType) {
    case "Patient": return "patient";
    case "Device": return "device";
    case "Condition": return "condition";
    case "Procedure": return "procedure";
    case "MedicationStatement": return "medication";
    case "Observation": break;
    default: return null;
  }
  const c = r.code?.coding?.[0];
  const k = c ? conceptKey(c.system, c.code) : "";
  const n = OBS_NAME.get(k);
  // the published profile names use "breastfeeding" for the vocab key lactation
  if (n === "contraception" || n === "pregnancy") return `${n}-interval`;
  if (n === "lactation") return "breastfeeding-interval";
  if (n) return kebab(n);
  const q = QUESTION_OF.get(k);
  if (q) return `answer-${q}`;
  if (r.effectivePeriod) return "custom-interval";
  if (r.component) return "custom-reading";
  return "valueBoolean" in r ? "custom-boolean" : "valueCodeableConcept" in r ? "custom-coded" : "custom-quantity";
}

/**
 * Resolves a reference within the Bundle (as the profiles' cy-b-references): an exact fullUrl;
 * or Type/id against the referring entry's RESTful fullUrl base. Nothing else resolves: not Type/id
 * from a urn:uuid or resource:N entry, and not a version-specific (_history) reference.
 */
function resolveRef(entries: Json[], from: Json, ref: unknown): Json | null {
  if (typeof ref !== "string") return null;
  const one = (xs: Json[]) => (xs.length === 1 ? xs[0] : null);
  const exact = entries.filter((e) => e.fullUrl === ref);
  if (exact.length) return one(exact);
  const m = /^([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})$/.exec(ref);
  if (!m) return null;
  const base = /^(https?:\/\/.+\/)[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/.exec(String(from?.fullUrl ?? ""))?.[1];
  // R4 Bundle resolution: a relative Type/id resolves only against a RESTful fullUrl's base
  // (urn:uuid and resource:N entries have none); a version-specific reference never resolves
  return base ? one(entries.filter((e) => e.fullUrl === base + ref)) : null;
}

/**
 * Inverse of toBundle. Content must be exactly what toBundle writes; addressing and order are
 * free, as the profiles allow: entries in any order, any distinct fullUrls, any Resource.id,
 * subject / asserter / device references in any form that resolves to the Patient or Device,
 * meta.profile naming the resource's own profile, and the SUBSETTED tag with or without its
 * display. Throws on anything else.
 */
export function fromBundle(bundle: Json): CycleYear {
  if (bundle?.resourceType !== "Bundle" || bundle.type !== "collection") throw new Error("not a collection Bundle");
  for (const k of Object.keys(bundle)) if (!["resourceType", "id", "meta", "type", "entry"].includes(k)) throw new Error(`Bundle.${k} is not carried`);
  let subsetted = false;
  if (bundle.meta !== undefined) {
    const { profile, tag, ...rest } = bundle.meta ?? {};
    if (Object.keys(rest).length) throw new Error("Bundle.meta other than its profile and the SUBSETTED tag");
    if (profile !== undefined && JSON.stringify(profile) !== JSON.stringify([PROFILE_URL("bundle")])) throw new Error("Bundle.meta.profile names another profile");
    if (tag !== undefined) {
      const { display, ...t } = tag?.[0] ?? {};
      if (tag.length !== 1 || JSON.stringify(t) !== JSON.stringify({ system: SUBSETTED.system, code: SUBSETTED.code }) || (display !== undefined && display !== SUBSETTED.display)) throw new Error("Bundle.meta.tag other than SUBSETTED");
      subsetted = true;
    }
  }
  const rawEntries: Json[] = Array.isArray(bundle.entry) ? bundle.entry : [];
  const urls = new Set<string>();
  for (const e of rawEntries) {
    for (const k of Object.keys(e ?? {})) if (!["fullUrl", "resource"].includes(k)) throw new Error(`Bundle.entry.${k} is not carried`);
    if (typeof e?.fullUrl !== "string" || !e.fullUrl || urls.has(e.fullUrl)) throw new Error("every entry needs a distinct fullUrl");
    urls.add(e.fullUrl);
  }
  const patEntries = rawEntries.filter((e) => e.resource?.resourceType === "Patient"), devEntries = rawEntries.filter((e) => e.resource?.resourceType === "Device");
  if (patEntries.length !== 1) throw new Error("the Bundle needs exactly one Patient");
  if (devEntries.length > 1) throw new Error("at most one Device");
  // addressing: references resolve to the Patient / Device; meta.profile names the resource's profile; ids are free
  const refTo = (from: Json, ref: Json, want: Json) => {
    if (ref == null || Object.keys(ref).some((k) => k !== "reference") || resolveRef(rawEntries, from, ref.reference) !== want) throw new Error(`a reference that does not resolve to the ${want?.resource?.resourceType ?? "?"}`);
  };
  const res: Json[] = rawEntries.map((e) => {
    const { id, meta, ...r } = e.resource ?? {};
    if (meta !== undefined && JSON.stringify(meta) !== JSON.stringify({ profile: [PROFILE_URL(profileNameOf(e.resource) ?? "?")] })) throw new Error(`${r.resourceType}.meta other than its own profile`);
    if (id !== undefined && (typeof id !== "string" || !/^[A-Za-z0-9\-.]{1,64}$/.test(id))) throw new Error(`${r.resourceType}.id is not an id`);
    if (r.resourceType === "Patient") { if (id === undefined && !r.name && !r.birthDate) throw new Error("an identity-free Patient carries an id"); return r; }
    if (r.resourceType === "Device") return r;
    refTo(e, r.subject, patEntries[0]);
    if (r.resourceType === "Condition") refTo(e, r.asserter, patEntries[0]);
    if (r.resourceType === "Observation") { if ((r.device !== undefined) !== (devEntries.length === 1)) throw new Error("Observation.device must name the Device exactly when the Bundle has one"); if (r.device !== undefined) refTo(e, r.device, devEntries[0]); }
    // the references are checked; the content checks below see the canonical spelling
    return { ...r, ...(r.subject ? { subject: SUBJECT } : {}), ...(r.asserter ? { asserter: SUBJECT } : {}), ...(r.device ? { device: DEVICE_REF } : {}) };
  });
  const labels: Record<string, string> = {};
  /** The concept key of a one-coding CodeableConcept; checks and records its display. */
  const cKey = (cc: Json, asObservationCode = false): ConceptKey => {
    if (cc?.coding?.length !== 1) throw new Error("expected exactly one coding");
    const { system, code, display } = cc.coding[0];
    const k = conceptKey(system, code);
    const fixed = asObservationCode ? OBS_CODE_DISPLAY.get(k) : undefined;
    if (fixed != null) { if (display !== fixed) throw new Error(`${k} must carry display "${fixed}"`); }
    else if (display != null) {
      if (BUILTIN_CONCEPTS.has(k)) throw new Error(`built-in concept ${k} carries a display`);
      if (labels[k] != null && labels[k] !== display) throw new Error(`${k} carries two different displays`);
      labels[k] = display;
    }
    return k;
  };
  const isCode = (r: Json, c: Code) => cKey(r.code, true) === key(c);
  const pat = res.find((r) => r.resourceType === "Patient");
  for (const k of Object.keys(pat)) if (!["resourceType", "name", "birthDate"].includes(k)) throw new Error(`Patient.${k} is not carried`);
  const dev = res.find((r) => r.resourceType === "Device") ?? null;
  if (dev) {
    for (const k of Object.keys(dev)) if (!["resourceType", "deviceName", "version"].includes(k)) throw new Error(`Device.${k} is not carried`);
    if (dev.deviceName?.length !== 1 || dev.deviceName[0].type !== "user-friendly-name" || typeof dev.deviceName[0].name !== "string") throw new Error("Device needs one user-friendly deviceName");
    if (dev.version != null && (dev.version.length !== 1 || typeof dev.version[0].value !== "string")) throw new Error("Device.version must be one value");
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
  // every fact becomes one entry of its series' day (the time from its dateTime); normalize() picks each day's spelling
  const entries = new Map<string, DayEntry[][]>();
  const entry = (series: string, d: number, value: unknown, dt: unknown) =>
    { let a = entries.get(series); if (!a) entries.set(series, (a = Array.from({ length: days }, () => []))); a[d].push({ value, time: unstamp(String(dt))[1] }); };
  const dayOf = (s: string) => {
    const d = dayDiff(start, String(s).slice(0, 10));
    if (!(d >= 0 && d < days)) throw new Error(`date ${s} outside the window`);
    return d;
  };
  const bleedSeen: { d: number; time: string | null; b: boolean }[] = [], flowSeen: { d: number; time: string | null; f: string }[] = [];
  let bbt: Bbt | null = null;
  /** custom series: shape, unit, and its facts in Bundle order (a reading: component code → value) */
  const custom = new Map<ConceptKey, { shape: string; unit?: string; facts: { d: number; dt: unknown; v: any }[]; comps?: Map<ConceptKey, { shape: string; unit?: string; vals: any[] }> }>();
  const builtinOf = new Map<ConceptKey, string>(Object.entries(OBS).map(([n, c]) => [key(c), n]));
  const procByCode = new Map<ConceptKey, (typeof PROCEDURE)[number]>(PROCEDURE.map((k) => [PROCEDURE_CODE[k], k]));
  const ivByPair = new Map(Object.entries(INTERVAL_CODE).map(([k, v]) => [`${v.code} ${v.value}`, k]));

  if (pat.name || pat.birthDate) {
    if (pat.name && (pat.name.length !== 1 || !(pat.name[0].family || pat.name[0].given))) throw new Error("Patient.name must be one HumanName with family and/or given");
    m.patient = { ...(pat.name?.[0]?.family ? { family: pat.name[0].family } : {}), ...(pat.name?.[0]?.given ? { given: pat.name[0].given } : {}), ...(pat.birthDate ? { birthDate: pat.birthDate } : {}) };
  }
  for (const r of res) {
    if (r === win || r === pat || r === dev) continue;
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
      const [pd, pt] = /T/.test(String(r.performedDateTime)) ? unstamp(String(r.performedDateTime)) : [String(r.performedDateTime), null];
      if (pd >= start) dayOf(pd); // inside the window: must be a day in it
      const t = pt != null ? { time: pt } : {};
      m.procedures.push(kind ? { kind, date: pd, ...t } as Procedure : { code: v, date: pd, ...t });
      continue;
    }
    if (r?.resourceType === "MedicationStatement") {
      const status = r.status === "completed" ? "taken" : r.status === "not-taken" ? "not-taken" : null;
      if (!status) throw new Error(`MedicationStatement status ${r.status}`);
      let dose: MedDose | undefined;
      if (r.dosage != null) {
        if (!Array.isArray(r.dosage) || r.dosage.length !== 1) throw new Error("MedicationStatement.dosage must have 1 element");
        const dr = r.dosage[0]?.doseAndRate;
        if (!Array.isArray(dr) || dr.length !== 1 || !dr[0]?.doseQuantity) throw new Error("MedicationStatement.dosage.doseAndRate must carry 1 doseQuantity");
        const dq = dr[0].doseQuantity;
        if (dq.system !== SYS.ucum || dq.unit !== dq.code || typeof dq.value !== "number") throw new Error("malformed doseQuantity");
        const s = String(dq.value);
        if (/e/i.test(s)) throw new Error("doseQuantity in exponent form");
        const scale = (s.split(".")[1] ?? "").length;
        dose = { value: Math.round(dq.value * 10 ** scale), scale, unit: dq.code };
      }
      entry("medications", dayOf(r.effectiveDateTime), { code: cKey(r.medicationCodeableConcept), status, ...(dose ? { dose } : {}) }, r.effectiveDateTime);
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
    const vital = !name && R4_VITAL_SIGN_CODES.has(code);
    if (JSON.stringify(r.category) !== JSON.stringify(vital ? [{ coding: [{ system: VITAL_SIGNS.system, code: VITAL_SIGNS.code, display: VITAL_SIGNS.display }] }] : undefined))
      throw new Error(`${code}: category vital-signs exactly on vital-sign custom series`);
    const isTempObs = name === "bbt" || name === "skinTempDeviation" || name === "skinTempAbsolute";
    if (r.component && ((name && !isTempObs) || r.effectivePeriod)) throw new Error("component only on coverage statements, temp exclusions, and custom readings");
    if (r.effectivePeriod) {
      const value = cKey(r.valueCodeableConcept);
      const kind = ivByPair.get(`${code} ${value}`);
      const iv: Interval = kind ? { kind: kind as any, start: dayOf(r.effectivePeriod.start), end: dayOf(r.effectivePeriod.end) }
        : { code, value, start: dayOf(r.effectivePeriod.start), end: dayOf(r.effectivePeriod.end) };
      m.intervals.push(iv);
      continue;
    }
    const d = dayOf(r.effectiveDateTime);
    const once = (series: string, v: any) => entry(series, d, v, r.effectiveDateTime);
    const valueKey = () => cKey(r.valueCodeableConcept);
    const question = questionOfCode.get(code);
    if (question) {
      if (isCodedQuestion(question)) {
        const v = valueKey();
        const t = unstamp(String(r.effectiveDateTime))[1];
        m.answers.push({ question, day: d, value: answerNames(question).find((a) => answerKey(question, a) === v) ?? v, ...(t != null ? { time: t } : {}) });
      } else {
        if (r.valueQuantity?.code !== (QUESTIONS[question] as any).unit || r.valueQuantity.unit !== r.valueQuantity.code) throw new Error(`answer to ${question} with unit ${r.valueQuantity?.code}`);
        const t = unstamp(String(r.effectiveDateTime))[1];
        m.answers.push({ question, day: d, value: r.valueQuantity.value, ...(t != null ? { time: t } : {}) });
      }
      continue;
    }
    const time = unstamp(String(r.effectiveDateTime))[1];
    if (name === "bleeding") { if (typeof r.valueBoolean !== "boolean") throw new Error("bleeding without valueBoolean"); bleedSeen.push({ d, time, b: r.valueBoolean }); }
    else if (name === "flow") { const v = valueKey(); const f = Object.keys(FLOW_VALUE).find((x) => FLOW_VALUE[x] === v); if (!f) throw new Error(`unknown flow ${v}`); flowSeen.push({ d, time, f }); }
    else if (name === "pain") once("pain", r.valueQuantity.value);
    else if (name === "symptom") once("symptoms", valueKey());
    else if (name === "sleep") once("sleep", r.valueQuantity.value);
    else if (name === "volume") once("volume", r.valueQuantity.value);
    else if (name === "skinTempDeviation" || name === "skinTempAbsolute" || name === "bbt") {
      const unit = r.valueQuantity.code;
      let excluded = false;
      let excludeReason: string | undefined;
      if (r.component) {
        if (!Array.isArray(r.component) || r.component.length < 1 || r.component.length > 2) throw new Error("malformed temp exclusion component");
        for (const cp of r.component) {
          const ck = cKey(cp.code);
          if (ck === key(EXCLUDED_COMP) && cp.valueBoolean === true) excluded = true;
          else if (ck === key(EXCLUDE_REASON_COMP) && cp.valueCodeableConcept) {
            const rk = cKey(cp.valueCodeableConcept);
            excludeReason = EXCLUDE_REASON_BY_KEY.get(rk) ?? rk;
          } else throw new Error(`unexpected temp component ${ck}`);
        }
        if (!excluded) throw new Error("temp exclusion component without reading-excluded=true");
      }
      const val = Math.round(r.valueQuantity.value * 100);
      const tObj: any = { value: val, ...(excluded ? { excluded: true, ...(excludeReason ? { excludeReason } : {}) } : {}) };
      if (name === "bbt") {
        if (!bbt) bbt = { unit, values: Array(days).fill(null) };
        else if (bbt.unit !== unit) throw new Error("BBT readings disagree on unit");
        once("bbt", tObj);
      } else {
        const kind = name === "skinTempDeviation" ? "deviation" : "absolute";
        if (!m.skinTemp) m.skinTemp = { kind, unit, values: Array(days).fill(null) };
        else if (m.skinTemp.kind !== kind || m.skinTemp.unit !== unit) throw new Error("skin temperature readings disagree on kind or unit");
        once("skinTemp", tObj);
      }
    }
    else if (name === "pill") { if (typeof r.valueBoolean !== "boolean") throw new Error("pill log without valueBoolean"); once("pill", r.valueBoolean ? "taken" : "missed"); } else if (name && (CODED_SERIES as string[]).includes(name)) {
      const v = valueKey();
      const s = name as (typeof CODED_SERIES)[number];
      const li = (LEVELS[s] as readonly string[]).indexOf(v);
      once(s, li >= 0 ? LEVEL_NAMES[s][li] : v);
    } else if (name) throw new Error(`${code} cannot appear as a dated fact`);
    else {
      // custom series
      const valueShape = (x: Json) => ("valueBoolean" in x ? "boolean" : "valueCodeableConcept" in x ? "coded" : "valueQuantity" in x ? "quantity" : null);
      const valueOf = (x: Json, sh: string) => (sh === "boolean" ? x.valueBoolean : sh === "coded" ? cKey(x.valueCodeableConcept) : x.valueQuantity.value);
      const ucumOk = (q: Json) => q.unit === q.code && q.system === SYS.ucum;
      if (r.component) {
        if (valueShape(r) || !Array.isArray(r.component) || !r.component.length) throw new Error(`custom reading ${code} with components and a value of its own`);
        let c = custom.get(code);
        if (!c) { c = { shape: "components", facts: [], comps: new Map() }; custom.set(code, c); }
        if (c.shape !== "components") throw new Error(`custom series ${code} mixes value types`);
        const fi = c.facts.length, seenK = new Set<string>();
        c.facts.push({ d, dt: r.effectiveDateTime, v: null });
        for (const x of r.component) {
          const kc = cKey(x.code), sh = valueShape(x);
          if (!sh) throw new Error(`component ${kc} of ${code} without a supported value`);
          let k = c.comps!.get(kc);
          if (!k) { k = { shape: sh, unit: x.valueQuantity?.code, vals: [] }; c.comps!.set(kc, k); }
          if (k.shape !== sh || (sh === "quantity" && (k.unit !== x.valueQuantity.code || !ucumOk(x.valueQuantity))) || seenK.has(kc)) throw new Error(`component ${kc} of ${code} mixes value types or units, or repeats`);
          seenK.add(kc);
          k.vals[fi] = valueOf(x, sh);
        }
        continue;
      }
      const shape = valueShape(r);
      if (!shape) throw new Error(`custom fact ${code} without a supported value`);
      let c = custom.get(code);
      if (!c) { c = { shape, unit: r.valueQuantity?.code, facts: [] }; custom.set(code, c); }
      if (c.shape !== shape || (shape === "quantity" && (c.unit !== r.valueQuantity.code || r.valueQuantity.unit !== r.valueQuantity.code || r.valueQuantity.system !== SYS.ucum)))
        throw new Error(`custom series ${code} mixes value types or units`);
      c.facts.push({ d, dt: r.effectiveDateTime, v: shape === "boolean" ? r.valueBoolean : shape === "coded" ? valueKey() : r.valueQuantity.value });
    }
  }

  // bleeding: at each day and time the facts determine the multiset of states. Each flow-none
  // fact pairs with a false bleeding fact and each flow level with a true one (which ones does not
  // matter: the facts carry nothing else); the unpaired false facts are no-bleeding, the unpaired
  // true ones "bleeding" (amount not given).
  const at = new Map<string, { d: number; time: string | null; f: number; t: number; none: number; levels: string[] }>();
  const slot = (d: number, time: string | null) => { const k = `${d}@${time}`; let x = at.get(k); if (!x) at.set(k, (x = { d, time, f: 0, t: 0, none: 0, levels: [] })); return x; };
  for (const x of bleedSeen) { const g = slot(x.d, x.time); if (x.b) g.t++; else g.f++; }
  for (const x of flowSeen) { const g = slot(x.d, x.time); if (x.f === "flow-none") g.none++; else g.levels.push(x.f); }
  for (const g of at.values()) {
    if (g.none > g.f) throw new Error(`a flow-none fact without a false bleeding fact on day ${g.d}`);
    if (g.levels.length > g.t) throw new Error(`a flow fact without a true bleeding fact on day ${g.d}`);
    const dt = `${addDays(start, g.d)}${g.time ? stamp("", g.time) : ""}`;
    const states: Bleeding[] = [...Array(g.none).fill("flow-none"), ...Array(g.f - g.none).fill("no-bleeding"), ...(g.levels as Bleeding[]), ...Array(g.t - g.levels.length).fill("bleeding")];
    for (const st of states) { if (!BLEEDING.includes(st)) throw new Error(`bad bleeding state ${st}`); entry("bleeding", g.d, st, dt); }
  }
  const slots = (name: string) => (entries.get(name) ?? Array.from({ length: days }, () => [])).map((es) => (es.length ? es.map((e) => ({ value: e.value, ...(e.time ? { time: e.time } : {}) })) : null));
  for (const k of ["bleeding", "volume", "pain", "sleep", "pill", ...CODED_SERIES]) (m as any)[k] = slots(k);
  m.symptoms = slots("symptoms").map((x) => x ?? []) as any;
  m.medications = slots("medications").map((x) => x ?? []) as any;
  const tempSlots = (name: string) =>
    (entries.get(name) ?? Array.from({ length: days }, () => [])).map((es) =>
      es.length ? es.map((e) => ({ ...e.value, ...(e.time ? { time: e.time } : {}) })) : null);
  if (bbt) { bbt.values = tempSlots("bbt") as any; m.bbt = bbt; }
  if (m.skinTemp) m.skinTemp.values = tempSlots("skinTemp") as any;
  const decimals = (x: number) => { const s = String(x); if (/e/i.test(s)) throw new Error(`quantity ${s} in exponent form`); return (s.split(".")[1] ?? "").length; };
  const daysOf = (facts: { d: number; dt: unknown }[], value: (i: number) => any) => {
    const out: any[] = Array.from({ length: days }, () => null);
    facts.forEach((f, i) => { const t = unstamp(String(f.dt))[1]; (out[f.d] ??= []).push({ value: value(i), ...(t ? { time: t } : {}) }); });
    return out;
  };
  for (const [code, c] of custom) {
    if (c.shape === "components") {
      const ks = [...c.comps!.entries()];
      const components = ks.map(([kc, k]) => (k.shape === "quantity" ? { code: kc, shape: "quantity" as const, unit: k.unit!, scale: Math.max(0, ...k.vals.filter((v) => v != null).map(decimals)) } : { code: kc, shape: k.shape as "boolean" | "coded" }));
      const values = daysOf(c.facts, (i) => components.map((k, j) => {
        const v = ks[j][1].vals[i];
        return v == null ? null : k.shape === "quantity" ? Math.round(v * 10 ** k.scale) : v;
      }));
      m.custom.push({ code, shape: "components", components, values });
    } else if (c.shape === "boolean") m.custom.push({ code, shape: "boolean", values: daysOf(c.facts, (i) => c.facts[i].v) });
    else if (c.shape === "coded") m.custom.push({ code, shape: "coded", values: daysOf(c.facts, (i) => c.facts[i].v).map((x) => x ?? []) });
    else {
      const scale = Math.max(0, ...c.facts.map((f) => decimals(f.v)));
      m.custom.push({ code, shape: "quantity", unit: c.unit!, scale, values: daysOf(c.facts, (i) => Math.round(c.facts[i].v * 10 ** scale)) });
    }
  }
  m.labels = labels;
  m.reduced = subsetted;
  const errs = errors(m);
  if (errs.length) throw new Error(`the Bundle maps to an invalid model: ${errs[0].path}: ${errs[0].message}`);
  return normalize(m);
}

/** Facts in a Bundle by Observation.code key (for reports and tests). */
export function factsByCode(bundle: Json): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of bundle.entry) { const c = e.resource.code.coding[0]; const k = conceptKey(c.system, c.code); out.set(k, (out.get(k) ?? 0) + 1); }
  return out;
}
