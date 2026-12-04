/**
 * to-bundle.ts — the FHIR R4 representation of a cycle-log model.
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
  VITAL_SIGNS, BUILTIN_CONCEPTS, R4_VITAL_SIGN_CODES, canonInstant, conceptKey, emptyModel, errors, instantProblem, normalize, parseConcept, toFhirInstant,
  QUESTIONS, QUESTION_NAMES, isCodedQuestion, answerKey, answerNames,
  EXCLUDE_REASON, EXCLUDED_COMP, EXCLUDE_REASON_COMP, EXCLUDE_REASON_KEY, EXCLUDE_REASON_BY_KEY,
  dayEntries, tempDayEntries, type DayEntry, type ComponentValue, type NormTempEntry,
  type Bbt, type Bleeding, type Code, type ConceptKey, type CycleLog, type Interval, type MedDose, type Procedure, type Question, type SkinTemp,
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
export function deviceResource(src: NonNullable<CycleLog["source"]>): Json {
  return { resourceType: "Device", deviceName: [{ name: src.name, type: "user-friendly-name" }], ...(src.version != null ? { version: [{ value: src.version }] } : {}) };
}

/**
 * The Patient entry. With identity: name and/or birthDate, no id. Without: the
 * least assertive Patient that is valid R4, {"resourceType":"Patient","id":"0"}
 * (an empty Patient fails bdl-5; the id "0" asserts nothing clinical). See MAPPING.md §1.
 */
export function patientResource(p: CycleLog["patient"]): Json {
  if (!p) return { resourceType: "Patient", id: "0" };
  const name = p.family || p.given?.length ? [{ ...(p.family ? { family: p.family } : {}), ...(p.given?.length ? { given: p.given } : {}) }] : undefined;
  return { resourceType: "Patient", ...(name ? { name } : {}), ...(p.birthDate ? { birthDate: p.birthDate } : {}) };
}

const key = (c: Code) => conceptKey(c.system, c.code);
/**
 * Entry order:
 *   1. Patient (resource:0)
 *   2. Device (resource:1, if source)
 *   3. Conditions (canonical concept order)
 *   4. Procedures (all procedures, sorted by date, kind, code, time)
 *   5. Dated observations / medications / intervals / answers, sorted by (date, rank, sub-rank).
 */
export const RANK = {
  interval: 1, answer: 2, bleeding: 3, flow: 4, volume: 5, pain: 6, symptom: 7, bbt: 8, skinTemp: 9,
  mucus: 10, ovulationTest: 11, progesteroneTest: 12, pregnancyTest: 13, sex: 14, mood: 15, energy: 16, sleep: 17, pill: 18,
  medication: 19, custom: 20,
} as const;
const skinTempCode = (t: SkinTemp) => (t.kind === "deviation" ? OBS.skinTempDeviation : OBS.skinTempAbsolute);

/* ------------------------------------------------------------------ */
/* toBundle                                                            */
/* ------------------------------------------------------------------ */

export function toBundle(model: CycleLog): Json {
  const errs = errors(model);
  if (errs.length) throw new Error(`invalid model: ${errs.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  const m = normalize(model);
  /** A Coding for a concept key; the fixed displays of built-in Observation codes, labels for escapes. */
  const coding = (k: ConceptKey, fixedDisplay?: string) => {
    const { system, code } = parseConcept(k);
    const display = fixedDisplay ?? m.labels![k];
    return display ? { system, code, display } : { system, code };
  };
  const cc = (k: ConceptKey, fixedDisplay?: string) => ({ coding: [coding(k, fixedDisplay)] });
  const ccOf = (c: Code) => cc(key(c), c.display);
  // fresh reference objects in every fact, so that a caller editing one edits only that fact
  const subject = () => ({ ...SUBJECT });
  const device = m.source ? { device: { ...DEVICE_REF } } : {};
  const obs = (code: Json, effective: Json, value: Json, extra: Json = {}) =>
    ({ resourceType: "Observation", status: "final", ...(extra.category ? { category: extra.category } : {}), code, subject: subject(), ...effective, ...value, ...structuredClone(device), ...(extra.component ? { component: extra.component } : {}) });
  /** effectiveDateTime of an entry on `date`: the date, with the entry's time of day when it has one. */
  const onDate = (date: string, e: DayEntry) => ({ effectiveDateTime: stamp(date, e.time) });
  const qty = (value: number, unit: string) => ({ valueQuantity: { value, unit, system: SYS.ucum, code: unit } });
  // the three shape renderers
  const booleanFact = (code: Json, eff: Json, v: boolean) => obs(code, eff, { valueBoolean: v });
  const codedFact = (code: Json, eff: Json, v: ConceptKey) => obs(code, eff, { valueCodeableConcept: cc(v) });
  const quantityFact = (code: Json, eff: Json, v: number, unit: string) => obs(code, eff, qty(v, unit));

  const items: { date: string; rank: number; sub: number; res: Json }[] = [];
  const push = (date: string, rank: number, sub: number, res: Json) => items.push({ date, rank, sub, res });

  const procedures = (m.procedures ?? []).map((p: Procedure) =>
    ({ resourceType: "Procedure", status: "completed", code: cc("kind" in p ? PROCEDURE_CODE[p.kind] : p.code), subject: subject(), performedDateTime: stamp(p.date, p.time) }));

  (m.answers ?? []).forEach((a, i) => {
    const q = QUESTIONS[a.question];
    const value = isCodedQuestion(a.question)
      ? { valueCodeableConcept: cc(typeof a.value === "string" && answerNames(a.question).includes(a.value) ? answerKey(a.question, a.value)! : String(a.value)) }
      : qty(a.value as number, (q as any).unit);
    push(a.date, RANK.answer, i, obs(cc(q.code), { effectiveDateTime: stamp(a.date, a.time) }, value));
  });
  (m.intervals ?? []).forEach((iv, i) => {
    const { code, value } = "kind" in iv ? INTERVAL_CODE[iv.kind] : iv;
    push(iv.start, RANK.interval, i, obs(cc(code), { effectivePeriod: { start: iv.start, end: iv.end } }, { valueCodeableConcept: cc(value) }));
  });

  const E = (slot: unknown, set = false) => dayEntries(slot, set);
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

  for (const [date, slot] of Object.entries(m.bleeding ?? {})) {
    E(slot).forEach((e, j) => {
      const b = e.value as Bleeding;
      push(date, RANK.bleeding, 2 * j, booleanFact(ccOf(OBS.bleeding), onDate(date, e), b !== "no-bleeding" && b !== "flow-none"));
      if (FLOW_VALUE[b]) push(date, RANK.bleeding, 2 * j + 1, codedFact(ccOf(OBS.flow), onDate(date, e), FLOW_VALUE[b]));
    });
  }
  for (const [date, slot] of Object.entries(m.volume ?? {})) {
    E(slot).forEach((e, j) => push(date, RANK.volume, j, quantityFact(ccOf(OBS.volume), onDate(date, e), e.value, "mL")));
  }
  for (const [date, slot] of Object.entries(m.pain ?? {})) {
    E(slot).forEach((e, j) => push(date, RANK.pain, j, quantityFact(ccOf(OBS.pain), onDate(date, e), e.value, "{score}")));
  }
  for (const [date, slot] of Object.entries(m.symptoms ?? {})) {
    E(slot, true).forEach((e, j) => push(date, RANK.symptom, j, codedFact(ccOf(OBS.symptom), onDate(date, e), e.value)));
  }
  if (m.bbt?.values) {
    const unit = m.bbt.unit;
    for (const [date, slot] of Object.entries(m.bbt.values)) {
      tempDayEntries(slot).forEach((e, j) =>
        push(date, RANK.bbt, j, obs(ccOf(OBS.bbt), { effectiveDateTime: stamp(date, e.time) }, qty(e.value, unit), tempComp(e))));
    }
  }
  if (m.skinTemp?.values) {
    const t = m.skinTemp;
    for (const [date, slot] of Object.entries(t.values)) {
      tempDayEntries(slot).forEach((e, j) =>
        push(date, RANK.skinTemp, j, obs(ccOf(skinTempCode(t)), { effectiveDateTime: stamp(date, e.time) }, qty(e.value, t.unit), tempComp(e))));
    }
  }
  for (const s of CODED_SERIES) {
    for (const [date, slot] of Object.entries((m as any)[s] ?? {})) {
      E(slot).forEach((e, j) => {
        const li = (LEVEL_NAMES[s] as readonly string[]).indexOf(e.value);
        push(date, RANK[s], j, codedFact(ccOf(OBS[s]), onDate(date, e), li >= 0 ? LEVELS[s][li] : e.value));
      });
    }
  }
  for (const [date, slot] of Object.entries(m.sleep ?? {})) {
    E(slot).forEach((e, j) => push(date, RANK.sleep, j, quantityFact(ccOf(OBS.sleep), onDate(date, e), e.value, "min")));
  }
  for (const [date, slot] of Object.entries(m.pill ?? {})) {
    E(slot).forEach((e, j) => push(date, RANK.pill, j, booleanFact(ccOf(OBS.pill), onDate(date, e), e.value === "taken")));
  }
  for (const [date, slot] of Object.entries(m.medications ?? {})) {
    E(slot, true).forEach((e, j) => {
      const dose = e.value.dose as MedDose | null | undefined;
      const dosage = dose
        ? { dosage: [{ doseAndRate: [{ doseQuantity: { value: dose.value, unit: dose.unit, system: SYS.ucum, code: dose.unit } }] }] }
        : {};
      push(date, RANK.medication, j, {
        resourceType: "MedicationStatement", status: e.value.status === "taken" ? "completed" : "not-taken",
        medicationCodeableConcept: cc(e.value.code), subject: subject(), ...onDate(date, e), ...dosage,
      });
    });
  }
  (m.custom ?? []).forEach((c, i) => {
    const code = cc(c.code);
    // a vital-sign code: the R4 vital-signs category (MAPPING.md §1)
    const ex = R4_VITAL_SIGN_CODES.has(c.code) ? { category: [ccOf(VITAL_SIGNS)] } : {};
    for (const [date, slot] of Object.entries(c.values ?? {})) {
      E(slot, c.shape === "coded").forEach((e, j) => {
        const sub = i * 100000 + j;
        if (c.shape === "boolean") push(date, RANK.custom, sub, obs(code, onDate(date, e), { valueBoolean: e.value }, ex));
        else if (c.shape === "coded") push(date, RANK.custom, sub, obs(code, onDate(date, e), { valueCodeableConcept: cc(e.value) }, ex));
        else if (c.shape === "quantity") push(date, RANK.custom, sub, obs(code, onDate(date, e), qty(e.value, c.unit), ex));
        else {
          const r = e.value as ComponentValue[];
          const component = c.components.flatMap((k, jj) => {
            const v = r[jj];
            if (v == null) return [];
            const value = k.shape === "boolean" ? { valueBoolean: v } : k.shape === "coded" ? { valueCodeableConcept: cc(v as string) } : qty(v as number, k.unit);
            return [{ code: cc(k.code), ...value }];
          });
          push(date, RANK.custom, sub, obs(code, onDate(date, e), {}, { ...ex, component }));
        }
      });
    }
  });

  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.rank - b.rank || a.sub - b.sub);
  const conditions = (m.conditions ?? []).map((c) => ({
    resourceType: "Condition",
    ...(c.status ? { clinicalStatus: { coding: [{ system: SYS.conditionClinical, code: c.status }] } } : {}),
    code: cc(c.code), subject: subject(), ...(c.onset ? { onsetDateTime: c.onset } : {}), asserter: subject(),
  }));
  const resources = [
    patientResource(m.patient), ...(m.source ? [deviceResource(m.source)] : []),
    ...conditions, ...procedures, ...items.map((x) => x.res),
  ];
  const bundle = {
    resourceType: "Bundle",
    ...(m.reduced ? { meta: { tag: [{ ...SUBSETTED }] } } : {}),
    type: "collection",
    ...(m.exportedAt ? { timestamp: toFhirInstant(m.exportedAt) } : {}),
    entry: resources.map((resource, i) => ({ fullUrl: `resource:${i}`, resource })),
  };
  return bundle;
}

/* ------------------------------------------------------------------ */
/* Canonical serialization                                             */
/* ------------------------------------------------------------------ */

/**
 * The only keys a cycle-log Bundle contains, in canonical order: FHIR's element
 * order for Bundle, entry, Patient, HumanName, Device (deviceName, version),
 * Observation (incl. component), MedicationStatement, Procedure, Condition,
 * CodeableConcept, Coding, Quantity, Period and Reference, merged into one list
 * without conflict.
 */
export const KEY_ORDER = [
  "resourceType", "id", "meta", "tag", "name", "type", "timestamp", "entry", "fullUrl", "resource", "deviceName", "version",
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

/** The canonical URL of a cycle-log profile (profiles/shapes.ts SD_URL). */
export const PROFILE_URL = (name: string) => `https://joshuamandel.com/shc2-poc/StructureDefinition/cycle-log-${name}`;
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const OBS_NAME = new Map<string, string>(Object.entries(OBS).map(([n, c]) => [key(c), n]));
const QUESTION_OF = new Map<string, string>(QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]));
/** The profile a resource of a cycle-log Bundle conforms to (by type, code and value), as profiles/shapes.ts names them. */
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
export function fromBundle(bundle: Json): CycleLog {
  if (bundle?.resourceType !== "Bundle" || bundle.type !== "collection") throw new Error("not a collection Bundle");
  for (const k of Object.keys(bundle)) if (!["resourceType", "id", "meta", "type", "timestamp", "entry"].includes(k)) throw new Error(`Bundle.${k} is not carried`);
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
  let exportedAt: string | null = null;
  if (bundle.timestamp !== undefined) {
    if (typeof bundle.timestamp !== "string" || !/T/.test(bundle.timestamp)) throw new Error("Bundle.timestamp must be a full FHIR instant with seconds and offset");
    unstamp(bundle.timestamp); // requires HH:MM:SS±HH:MM
    const ip = instantProblem(bundle.timestamp);
    if (ip) throw new Error(`Bundle.timestamp invalid: ${ip}`);
    exportedAt = canonInstant(bundle.timestamp);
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
  const pat = res.find((r) => r.resourceType === "Patient");
  for (const k of Object.keys(pat)) if (!["resourceType", "name", "birthDate"].includes(k)) throw new Error(`Patient.${k} is not carried`);
  const dev = res.find((r) => r.resourceType === "Device") ?? null;
  if (dev) {
    for (const k of Object.keys(dev)) if (!["resourceType", "deviceName", "version"].includes(k)) throw new Error(`Device.${k} is not carried`);
    if (dev.deviceName?.length !== 1 || dev.deviceName[0].type !== "user-friendly-name" || typeof dev.deviceName[0].name !== "string") throw new Error("Device needs one user-friendly deviceName");
    if (dev.version != null && (dev.version.length !== 1 || typeof dev.version[0].value !== "string")) throw new Error("Device.version must be one value");
  }
  const m = emptyModel();
  if (dev) m.source = { name: dev.deviceName[0].name, ...(dev.version ? { version: dev.version[0].value } : {}) };
  m.exportedAt = exportedAt;
  const questionOfCode = new Map<string, Question>(QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]));
  // every fact becomes one entry on its series' date (the time from its dateTime); normalize() picks each date's spelling
  const entries = new Map<string, Map<string, DayEntry[]>>();
  const entry = (series: string, date: string, value: unknown, time: string | null) => {
    let byDate = entries.get(series);
    if (!byDate) entries.set(series, (byDate = new Map()));
    let list = byDate.get(date);
    if (!list) byDate.set(date, (list = []));
    list.push({ value, time });
  };
  const bleedSeen: { date: string; time: string | null; b: boolean }[] = [];
  const flowSeen: { date: string; time: string | null; f: string }[] = [];
  let bbt: Bbt | null = null;
  /** custom series: shape, unit, and its facts in Bundle order */
  const custom = new Map<ConceptKey, { shape: string; unit?: string; facts: { date: string; time: string | null; v: any }[]; comps?: Map<ConceptKey, { shape: string; unit?: string; vals: any[] }> }>();
  const builtinOf = new Map<ConceptKey, string>(Object.entries(OBS).map(([n, c]) => [key(c), n]));
  const procByCode = new Map<ConceptKey, (typeof PROCEDURE)[number]>(PROCEDURE.map((k) => [PROCEDURE_CODE[k], k]));
  const ivByPair = new Map(Object.entries(INTERVAL_CODE).map(([k, v]) => [`${v.code} ${v.value}`, k]));

  if (pat.name || pat.birthDate) {
    if (pat.name && (pat.name.length !== 1 || !(pat.name[0].family || pat.name[0].given))) throw new Error("Patient.name must be one HumanName with family and/or given");
    m.patient = { ...(pat.name?.[0]?.family ? { family: pat.name[0].family } : {}), ...(pat.name?.[0]?.given ? { given: pat.name[0].given } : {}), ...(pat.birthDate ? { birthDate: pat.birthDate } : {}) };
  }
  for (const r of res) {
    if (r === pat || r === dev) continue;
    if (JSON.stringify(r?.subject) !== JSON.stringify(SUBJECT)) throw new Error(`${r?.resourceType} without subject resource:0`);
    if (r?.resourceType === "Observation" && JSON.stringify(r.device) !== JSON.stringify(dev ? DEVICE_REF : undefined)) throw new Error("Observation.device must reference the Device exactly when the card has one");
    if (r?.resourceType === "Condition") {
      if (JSON.stringify(r.asserter) !== JSON.stringify(SUBJECT)) throw new Error("Condition.asserter must be the Patient");
      const status = r.clinicalStatus ? r.clinicalStatus.coding?.[0]?.code : undefined;
      if (r.clinicalStatus && (r.clinicalStatus.coding?.length !== 1 || r.clinicalStatus.coding[0].system !== SYS.conditionClinical || !["active", "resolved"].includes(status))) throw new Error("unsupported Condition.clinicalStatus");
      m.conditions!.push({ code: cKey(r.code), ...(status ? { status } : {}), ...(r.onsetDateTime ? { onset: r.onsetDateTime } : {}) });
      continue;
    }
    if (r?.resourceType === "Procedure") {
      if (r.status !== "completed") throw new Error("Procedure status must be completed");
      const v = cKey(r.code); const kind = procByCode.get(v);
      const [pd, pt] = /T/.test(String(r.performedDateTime)) ? unstamp(String(r.performedDateTime)) : [String(r.performedDateTime), null];
      const t = pt != null ? { time: pt } : {};
      m.procedures!.push(kind ? { kind, date: pd, ...t } as Procedure : { code: v, date: pd, ...t });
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
        if (/e/i.test(String(dq.value))) throw new Error("doseQuantity in exponent form");
        dose = { value: dq.value, unit: dq.code };
      }
      const [md, mt] = unstamp(String(r.effectiveDateTime));
      entry("medications", md, { code: cKey(r.medicationCodeableConcept), status, ...(dose ? { dose } : {}) }, mt);
      continue;
    }
    if (r?.resourceType !== "Observation" || r.status !== "final") throw new Error(`unexpected ${r?.resourceType}`);
    const code = cKey(r.code, true);
    const name = builtinOf.get(code);
    const vital = !name && R4_VITAL_SIGN_CODES.has(code);
    if (JSON.stringify(r.category) !== JSON.stringify(vital ? [{ coding: [{ system: VITAL_SIGNS.system, code: VITAL_SIGNS.code, display: VITAL_SIGNS.display }] }] : undefined))
      throw new Error(`${code}: category vital-signs exactly on vital-sign custom series`);
    const isTempObs = name === "bbt" || name === "skinTempDeviation" || name === "skinTempAbsolute";
    if (r.component && ((name && !isTempObs) || r.effectivePeriod)) throw new Error("component only on temp exclusions and custom readings");
    if (r.effectivePeriod) {
      const value = cKey(r.valueCodeableConcept);
      const kind = ivByPair.get(`${code} ${value}`);
      const iv: Interval = kind ? { kind: kind as any, start: String(r.effectivePeriod.start), end: String(r.effectivePeriod.end) }
        : { code, value, start: String(r.effectivePeriod.start), end: String(r.effectivePeriod.end) };
      m.intervals!.push(iv);
      continue;
    }
    const [date, time] = unstamp(String(r.effectiveDateTime));
    const once = (series: string, v: any) => entry(series, date, v, time);
    const valueKey = () => cKey(r.valueCodeableConcept);
    const question = questionOfCode.get(code);
    if (question) {
      if (isCodedQuestion(question)) {
        const v = valueKey();
        m.answers!.push({ question, date, value: answerNames(question).find((a) => answerKey(question, a) === v) ?? v, ...(time != null ? { time } : {}) });
      } else {
        if (r.valueQuantity?.code !== (QUESTIONS[question] as any).unit || r.valueQuantity.unit !== r.valueQuantity.code) throw new Error(`answer to ${question} with unit ${r.valueQuantity?.code}`);
        m.answers!.push({ question, date, value: r.valueQuantity.value, ...(time != null ? { time } : {}) });
      }
      continue;
    }
    if (name === "bleeding") { if (typeof r.valueBoolean !== "boolean") throw new Error("bleeding without valueBoolean"); bleedSeen.push({ date, time, b: r.valueBoolean }); }
    else if (name === "flow") { const v = valueKey(); const f = Object.keys(FLOW_VALUE).find((x) => FLOW_VALUE[x] === v); if (!f) throw new Error(`unknown flow ${v}`); flowSeen.push({ date, time, f }); }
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
      const val = r.valueQuantity.value;
      const tObj: any = { value: val, ...(excluded ? { excluded: true, ...(excludeReason ? { excludeReason } : {}) } : {}) };
      if (name === "bbt") {
        if (!bbt) bbt = { unit, values: {} };
        else if (bbt.unit !== unit) throw new Error("BBT readings disagree on unit");
        once("bbt", tObj);
      } else {
        const kind = name === "skinTempDeviation" ? "deviation" : "absolute";
        if (!m.skinTemp) m.skinTemp = { kind, unit, values: {} };
        else if (m.skinTemp.kind !== kind || m.skinTemp.unit !== unit) throw new Error("skin temperature readings disagree on kind or unit");
        once("skinTemp", tObj);
      }
    }
    else if (name === "pill") { if (typeof r.valueBoolean !== "boolean") throw new Error("pill log without valueBoolean"); once("pill", r.valueBoolean ? "taken" : "missed"); }
    else if (name && (CODED_SERIES as string[]).includes(name)) {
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
        c.facts.push({ date, time, v: null });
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
      c.facts.push({ date, time, v: shape === "boolean" ? r.valueBoolean : shape === "coded" ? valueKey() : r.valueQuantity.value });
    }
  }

  // bleeding: at each date and time the facts determine the multiset of states. Each flow-none
  // fact pairs with a false bleeding fact and each flow level with a true one (which ones does not
  // matter: the facts carry nothing else); the unpaired false facts are no-bleeding, the unpaired
  // true ones "bleeding" (amount not given).
  const at = new Map<string, { date: string; time: string | null; f: number; t: number; none: number; levels: string[] }>();
  const slot = (date: string, time: string | null) => { const k = `${date}@${time}`; let x = at.get(k); if (!x) at.set(k, (x = { date, time, f: 0, t: 0, none: 0, levels: [] })); return x; };
  for (const x of bleedSeen) { const g = slot(x.date, x.time); if (x.b) g.t++; else g.f++; }
  for (const x of flowSeen) { const g = slot(x.date, x.time); if (x.f === "flow-none") g.none++; else g.levels.push(x.f); }
  for (const g of at.values()) {
    if (g.none > g.f) throw new Error(`a flow-none fact without a false bleeding fact on ${g.date}`);
    if (g.levels.length > g.t) throw new Error(`a flow fact without a true bleeding fact on ${g.date}`);
    const states: Bleeding[] = [...Array(g.none).fill("flow-none"), ...Array(g.f - g.none).fill("no-bleeding"), ...(g.levels as Bleeding[]), ...Array(g.t - g.levels.length).fill("bleeding")];
    for (const st of states) { if (!BLEEDING.includes(st)) throw new Error(`bad bleeding state ${st}`); entry("bleeding", g.date, st, g.time); }
  }
  const mapOf = (name: string): Record<string, any> => {
    const out: Record<string, any> = {};
    for (const [date, es] of entries.get(name) ?? []) {
      if (es.length) out[date] = es.map((e) => ({ value: e.value, ...(e.time ? { time: e.time } : {}) }));
    }
    return out;
  };
  for (const k of ["bleeding", "volume", "pain", "sleep", "pill", "symptoms", "medications", ...CODED_SERIES]) (m as any)[k] = mapOf(k);
  const tempMapOf = (name: string): Record<string, any> => {
    const out: Record<string, any> = {};
    for (const [date, es] of entries.get(name) ?? []) {
      if (es.length) out[date] = es.map((e) => ({ ...e.value, ...(e.time ? { time: e.time } : {}) }));
    }
    return out;
  };
  if (bbt) { bbt.values = tempMapOf("bbt"); m.bbt = bbt; }
  if (m.skinTemp) m.skinTemp.values = tempMapOf("skinTemp");
  const customMapOf = (facts: { date: string; time: string | null }[], value: (i: number) => any) => {
    const out: Record<string, any[]> = {};
    facts.forEach((f, i) => { (out[f.date] ??= []).push({ value: value(i), ...(f.time ? { time: f.time } : {}) }); });
    return out;
  };
  for (const [code, c] of custom) {
    if (c.shape === "components") {
      const ks = [...c.comps!.entries()];
      const components = ks.map(([kc, k]) => (k.shape === "quantity" ? { code: kc, shape: "quantity" as const, unit: k.unit! } : { code: kc, shape: k.shape as "boolean" | "coded" }));
      const values = customMapOf(c.facts, (i) => components.map((_, j) => ks[j][1].vals[i] ?? null));
      m.custom!.push({ code, shape: "components", components, values });
    } else if (c.shape === "boolean") m.custom!.push({ code, shape: "boolean", values: customMapOf(c.facts, (i) => c.facts[i].v) });
    else if (c.shape === "coded") m.custom!.push({ code, shape: "coded", values: customMapOf(c.facts, (i) => c.facts[i].v) });
    else {
      m.custom!.push({ code, shape: "quantity", unit: c.unit!, values: customMapOf(c.facts, (i) => c.facts[i].v) });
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
