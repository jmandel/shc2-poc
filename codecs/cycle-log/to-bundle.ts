/**
 * to-bundle.ts — the FHIR R4 representation of a cycle-log model.
 *
 *   toBundle(model)   → the exact Bundle a codec must emit (plain JSON object)
 *   stringify(bundle) → its canonical byte form (minified, fixed key order)
 *   fromBundle(b)     → the model back (throws on anything toBundle cannot produce)
 *
 * fromBundle(toBundle(m)) deep-equals normalize(m) for every valid m. See README.md (FHIR mapping).
 *
 * Every per-day Observation except BBT and bleeding/flow is rendered by one of
 * three shape renderers (boolean, coded, quantity) shared by built-ins and custom
 * series: a built-in is a pre-declared, cheaper spelling of a custom series.
 * Medications are MedicationStatements, procedures Procedures, reported
 * conditions Conditions, and the source application one Device.
 */
import { localAddressIssue } from "../../src/local-address.ts";
import {
  BLEEDING, CODED_SERIES, CONDITION_KEY_BY_KIND, CONDITION_KIND_BY_KEY, CONDITION_STATUS, CONDITION_STATUS_DISPLAY, EXCLUDE_REASON, EXCLUDE_REASON_BY_KEY,
  EXCLUDE_REASON_COMP, EXCLUDE_REASON_KEY, EXCLUDED_COMP, FLOW_VALUE, INTERVAL_CODE, LEVELS, LEVEL_NAMES,
  MEDICATION_KEY_BY_KIND, MEDICATION_KIND_BY_KEY, OBS, PROCEDURE, PROCEDURE_CODE, QUESTIONS, QUESTION_NAMES,
  R4_VITAL_SIGN_CODES, SYMPTOM_KEY_BY_KIND, SYMPTOM_KIND_BY_KEY, SYS, VITAL_SIGNS, answerKey, answerNames,
  builtinDisplay, canonInstant, ccToKey, codingToKey, conceptKey, datePart, emptyModel, errors, hasClinicalContent, instantProblem, isBuiltinDisplayKey,
  isCodedQuestion, isTextOnlyKey, normalize, parseConcept, textOnlyKey, toFhirDateTime, toFhirInstant,
  type Bbt, type Bleeding, type Code, type CodeableConcept, type ConceptKey, type CustomComponent,
  type CustomComponentsEntry, type CustomComponentValue, type CycleLog, type DateTime, type FhirDateTime,
  type Interval, type MedDose, type Procedure, type Question, type ShlInput, type SkinTemp, type TempEntry,
} from "./model-lib.ts";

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
function unstampDateTime(s: string): DateTime {
  const [d, t] = unstamp(s);
  return t != null ? `${d}T${t}` : d;
}
function unstampFhirDateTime(s: string): FhirDateTime {
  return /T/.test(s) ? unstampDateTime(s) : s;
}
/** The Bundle tag of a reduced card (R4 v3-ObservationValue: "some information has been removed"). */
export const SUBSETTED = { system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" };
/** The source application's Device, when the card names one: always resource:1. */
export const DEVICE_REF = { reference: "resource:1" };

/** The Device for a source application. */
export function deviceResource(src: NonNullable<CycleLog["source"]>): Json {
  return { resourceType: "Device", deviceName: [{ name: src.name, type: "user-friendly-name" }], ...(src.version != null ? { version: [{ value: src.version }] } : {}) };
}

/** Clinical fields only. The final entry order determines every resource's local id. */
export function patientResource(p: CycleLog["patient"]): Json {
  if (!p) return { resourceType: "Patient" };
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

  const ccKey = (k: ConceptKey, fixedDisplay?: string) => {
    const { system, code } = parseConcept(k);
    const disp = fixedDisplay ?? builtinDisplay(k);
    return { coding: [disp != null ? { system, code, display: disp } : { system, code }] };
  };
  const ccFromModel = (cc: CodeableConcept): Json => {
    if ("coding" in cc && Array.isArray(cc.coding) && cc.coding.length === 1) {
      const c = cc.coding[0];
      const disp = c.display ?? builtinDisplay(codingToKey(c));
      const coding = [disp != null ? { system: c.system, code: c.code, display: disp } : { system: c.system, code: c.code }];
      return cc.text != null ? { coding, text: cc.text } : { coding };
    }
    return { text: (cc as { text: string }).text };
  };
  const ccOf = (c: Code) => ccKey(key(c), c.display);
  // fresh reference objects in every fact, so that a caller editing one edits only that fact
  const subject = () => ({ ...SUBJECT });
  const device = m.source ? { device: { ...DEVICE_REF } } : {};
  const obs = (code: Json, effective: Json, value: Json, extra: Json = {}) =>
    ({ resourceType: "Observation", status: "final", ...(extra.category ? { category: extra.category } : {}), code, subject: subject(), ...effective, ...value, ...structuredClone(device), ...(extra.component ? { component: extra.component } : {}) });
  const effDate = (date: DateTime) => ({ effectiveDateTime: toFhirDateTime(date) });
  const qty = (value: number, unit: string) => ({ valueQuantity: { value, unit, system: SYS.ucum, code: unit } });
  // the three valueType renderers
  const booleanFact = (code: Json, eff: Json, v: boolean) => obs(code, eff, { valueBoolean: v });
  const codedKeyFact = (code: Json, eff: Json, k: ConceptKey) => obs(code, eff, { valueCodeableConcept: ccKey(k) });
  const quantityFact = (code: Json, eff: Json, v: number, unit: string) => obs(code, eff, qty(v, unit));

  const items: { date: string; rank: number; sub: number; res: Json }[] = [];
  const push = (date: string, rank: number, sub: number, res: Json) => items.push({ date, rank, sub, res });

  const procedures = (m.procedures ?? []).map((p: Procedure) => ({
    resourceType: "Procedure",
    status: "completed",
    code: typeof p.code === "string" ? ccKey(PROCEDURE_CODE[p.code]) : ccFromModel(p.code),
    subject: subject(),
    performedDateTime: toFhirDateTime(p.date),
  }));

  (m.answers ?? []).forEach((a, i) => {
    const q = QUESTIONS[a.question];
    const value = isCodedQuestion(a.question)
      ? { valueCodeableConcept: typeof a.value === "string" ? ccKey(answerKey(a.question, a.value)!) : ccFromModel(a.value as CodeableConcept) }
      : qty(a.value as number, (q as any).unit);
    push(datePart(a.date), RANK.answer, i, obs(ccKey(q.code), effDate(a.date), value));
  });
  (m.intervals ?? []).forEach((iv, i) => {
    const codeCC = "kind" in iv ? ccKey(INTERVAL_CODE[iv.kind].code) : ccFromModel(iv.code);
    const valCC = "kind" in iv ? ccKey(INTERVAL_CODE[iv.kind].value) : ccFromModel(iv.value);
    push(iv.start, RANK.interval, i, obs(codeCC, { effectivePeriod: { start: iv.start, end: iv.end } }, { valueCodeableConcept: valCC }));
  });

  const tempComp = (e: TempEntry) => {
    if (!e.excluded) return {};
    const comp: Json[] = [{ code: ccOf(EXCLUDED_COMP), valueBoolean: true }];
    if (e.excludeReason != null) {
      const valCC = typeof e.excludeReason === "string"
        ? ccKey(EXCLUDE_REASON_KEY[e.excludeReason])
        : ccFromModel(e.excludeReason);
      comp.push({ code: ccOf(EXCLUDE_REASON_COMP), valueCodeableConcept: valCC });
    }
    return { component: comp };
  };

  (m.bleeding ?? []).forEach((e, j) => {
    const d = datePart(e.date);
    const b = e.value;
    if (typeof b === "string") {
      push(d, RANK.bleeding, 2 * j, booleanFact(ccOf(OBS.bleeding), effDate(e.date), b !== "no-bleeding" && b !== "flow-none"));
      if (FLOW_VALUE[b]) push(d, RANK.bleeding, 2 * j + 1, codedKeyFact(ccOf(OBS.flow), effDate(e.date), FLOW_VALUE[b]));
    } else {
      push(d, RANK.bleeding, 2 * j + 1, obs(ccOf(OBS.flow), effDate(e.date), { valueCodeableConcept: ccFromModel(b) }));
    }
  });
  (m.volume ?? []).forEach((e, j) => push(datePart(e.date), RANK.volume, j, quantityFact(ccOf(OBS.volume), effDate(e.date), e.value, "mL")));
  (m.pain ?? []).forEach((e, j) => push(datePart(e.date), RANK.pain, j, quantityFact(ccOf(OBS.pain), effDate(e.date), e.value, "{score}")));
  (m.symptoms ?? []).forEach((e, j) => {
    const valCC = typeof e.value === "string" ? ccKey(SYMPTOM_KEY_BY_KIND[e.value]) : ccFromModel(e.value);
    push(datePart(e.date), RANK.symptom, j, obs(ccOf(OBS.symptom), effDate(e.date), { valueCodeableConcept: valCC }));
  });
  if (m.bbt?.entries.length) {
    const unit = m.bbt.unit;
    m.bbt.entries.forEach((e, j) =>
      push(datePart(e.date), RANK.bbt, j, obs(ccOf(OBS.bbt), effDate(e.date), qty(e.value, unit), tempComp(e))));
  }
  if (m.skinTemp?.entries.length) {
    const t = m.skinTemp;
    t.entries.forEach((e, j) =>
      push(datePart(e.date), RANK.skinTemp, j, obs(ccOf(skinTempCode(t)), effDate(e.date), qty(e.value, t.unit), tempComp(e))));
  }
  for (const s of CODED_SERIES) {
    ((m as any)[s] ?? []).forEach((e: { date: DateTime; value: string | CodeableConcept }, j: number) => {
      const valCC = typeof e.value === "string"
        ? ccKey(LEVELS[s][(LEVEL_NAMES[s] as readonly string[]).indexOf(e.value)])
        : ccFromModel(e.value);
      push(datePart(e.date), RANK[s], j, obs(ccOf(OBS[s]), effDate(e.date), { valueCodeableConcept: valCC }));
    });
  }
  (m.sleep ?? []).forEach((e, j) => push(datePart(e.date), RANK.sleep, j, quantityFact(ccOf(OBS.sleep), effDate(e.date), e.value, "min")));
  (m.pill ?? []).forEach((e, j) => push(datePart(e.date), RANK.pill, j, booleanFact(ccOf(OBS.pill), effDate(e.date), e.value === "taken")));
  (m.medications ?? []).forEach((e, j) => {
    const dose = e.dose;
    const dosage = dose
      ? { dosage: [{ doseAndRate: [{ doseQuantity: { value: dose.value, unit: dose.unit, system: SYS.ucum, code: dose.unit } }] }] }
      : {};
    const medCC = typeof e.code === "string" ? ccKey(MEDICATION_KEY_BY_KIND[e.code]) : ccFromModel(e.code);
    push(datePart(e.date), RANK.medication, j, {
      resourceType: "MedicationStatement",
      status: e.status === "taken" ? "completed" : "not-taken",
      medicationCodeableConcept: medCC,
      subject: subject(),
      ...effDate(e.date),
      ...dosage,
    });
  });
  (m.custom ?? []).forEach((c, i) => {
    const code = ccFromModel(c.code);
    const ck = ccToKey(c.code);
    // a vital-sign code: the R4 vital-signs category (README.md, FHIR mapping)
    const ex = !isTextOnlyKey(ck) && R4_VITAL_SIGN_CODES.has(ck) ? { category: [ccOf(VITAL_SIGNS)] } : {};
    if (c.valueType === "boolean") {
      c.entries.forEach((e, j) => push(datePart(e.date), RANK.custom, i * 100000 + j, obs(code, effDate(e.date), { valueBoolean: e.value }, ex)));
    } else if (c.valueType === "coded") {
      c.entries.forEach((e, j) => push(datePart(e.date), RANK.custom, i * 100000 + j, obs(code, effDate(e.date), { valueCodeableConcept: ccFromModel(e.value) }, ex)));
    } else if (c.valueType === "quantity") {
      c.entries.forEach((e, j) => push(datePart(e.date), RANK.custom, i * 100000 + j, obs(code, effDate(e.date), qty(e.value, c.unit), ex)));
    } else {
      const compByKey = new Map(c.components.map((k) => [ccToKey(k.code), k]));
      c.entries.forEach((e, j) => {
        const component = e.components.map((cv) => {
          const def = compByKey.get(ccToKey(cv.code))!;
          const value = def.valueType === "boolean"
            ? { valueBoolean: cv.value as boolean }
            : def.valueType === "coded"
              ? { valueCodeableConcept: ccFromModel(cv.value as CodeableConcept) }
              : qty(cv.value as number, def.unit);
          return { code: ccFromModel(cv.code), ...value };
        });
        push(datePart(e.date), RANK.custom, i * 100000 + j, obs(code, effDate(e.date), {}, { ...ex, component }));
      });
    }
  });

  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || a.rank - b.rank || a.sub - b.sub);
  const conditions = (m.conditions ?? []).map((c) => ({
    resourceType: "Condition",
    ...(c.status ? { clinicalStatus: { coding: [{ system: SYS.conditionClinical, code: c.status, display: CONDITION_STATUS_DISPLAY[c.status] }] } } : {}),
    code: typeof c.code === "string" ? ccKey(CONDITION_KEY_BY_KIND[c.code]) : ccFromModel(c.code),
    subject: subject(),
    ...(c.onset ? { onsetDateTime: c.onset } : {}),
    asserter: subject(),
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
    entry: resources.map((resource, i) => ({ fullUrl: `resource:${i}`, resource: { ...resource, id: String(i) } })),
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
  "status", "clinicalStatus", "category", "coding", "text", "value", "unit", "system", "code", "display",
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

/** Canonical minified JSON for an embedded `ShlInput`, matching `shc2_codec_kit::emit_shlink_json`. */
export function stringifyShlink(shl: ShlInput): string {
  const parts = [`"url":${JSON.stringify(shl.url)}`, `"key":${JSON.stringify(shl.key)}`];
  if (shl.exp != null) parts.push(`"exp":${JSON.stringify(shl.exp)}`);
  if (shl.flag != null) parts.push(`"flag":${JSON.stringify(shl.flag)}`);
  if (shl.label != null) parts.push(`"label":${JSON.stringify(shl.label)}`);
  return `{${parts.join(",")}}`;
}

/**
 * Exact decoded card contents emitted by `cycle-log.wasm`'s `shc_decode`:
 * - clinical only (no `shlink`): `{ bundle }`
 * - clinical + `shlink`: `{ bundle, shlink }`
 * - `{ shlink }` only (no clinical fields): `{ shlink }`
 */
export function toCardContents(model: CycleLog): Json {
  const errs = errors(model);
  if (errs.length) throw new Error(`invalid model: ${errs.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  const m = normalize(model);
  if (!m.shlink) return { bundle: toBundle(m) };
  if (!hasClinicalContent(m)) return { shlink: m.shlink };
  return { bundle: toBundle(m), shlink: m.shlink };
}

/** Canonical minified JSON string matching `cycle-log.wasm`'s `shc_decode` byte-for-byte. */
export function stringifyCardContents(model: CycleLog): string {
  const errs = errors(model);
  if (errs.length) throw new Error(`invalid model: ${errs.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  const m = normalize(model);
  if (!m.shlink) return `{"bundle":${stringify(toBundle(m))}}`;
  if (!hasClinicalContent(m)) return `{"shlink":${stringifyShlink(m.shlink)}}`;
  return `{"bundle":${stringify(toBundle(m))},"shlink":${stringifyShlink(m.shlink)}}`;
}

/* ------------------------------------------------------------------ */
/* fromBundle                                                          */
/* ------------------------------------------------------------------ */

/** The canonical URL of a cycle-log profile (profiles/shapes.ts SD_URL). */
export const PROFILE_URL = (name: string) => `https://lab.smarthealth.cards/StructureDefinition/cycle-log-${name}`;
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
  return base ? one(entries.filter((e) => e.fullUrl === base + ref)) : null;
}

/**
 * Inverse of toBundle. Content must be exactly what toBundle writes; addressing and order are
 * free, as the profiles allow: entries in any order, distinct fullUrls (resource:N requires id "N"),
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
    if (profile !== undefined) {
      const okBundleProfile =
        Array.isArray(profile) &&
        profile.length >= 1 &&
        profile.length <= 2 &&
        profile.every(
          (u: unknown) =>
            u === PROFILE_URL("bundle") ||
            u === "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle",
        );
      if (!okBundleProfile) throw new Error("Bundle.meta.profile names another profile");
    }
    if (tag !== undefined) {
      const { display, ...t } = tag?.[0] ?? {};
      if (tag.length !== 1 || JSON.stringify(t) !== JSON.stringify({ system: SUBSETTED.system, code: SUBSETTED.code }) || (display !== undefined && display !== SUBSETTED.display)) throw new Error("Bundle.meta.tag other than SUBSETTED");
      subsetted = true;
    }
  }
  let exportedAt: string | undefined;
  if (bundle.timestamp !== undefined) {
    if (typeof bundle.timestamp !== "string" || !/T/.test(bundle.timestamp)) throw new Error("Bundle.timestamp must be a full FHIR instant with seconds and offset");
    unstamp(bundle.timestamp); // requires HH:MM:SS±HH:MM (never Z, never missing seconds)
    const ip = instantProblem(bundle.timestamp);
    if (ip) throw new Error(`Bundle.timestamp invalid: ${ip}`);
    exportedAt = canonInstant(bundle.timestamp);
  }
  const rawEntries: Json[] = Array.isArray(bundle.entry) ? bundle.entry : [];
  const urls = new Set<string>();
  for (const e of rawEntries) {
    for (const k of Object.keys(e ?? {})) if (!["fullUrl", "resource"].includes(k)) throw new Error(`Bundle.entry.${k} is not carried`);
    if (typeof e?.fullUrl !== "string" || !e.fullUrl || urls.has(e.fullUrl)) throw new Error("every entry needs a distinct fullUrl");
    const issue = localAddressIssue(e.fullUrl, e.resource?.id);
    if (issue) throw new Error(issue);
    urls.add(e.fullUrl);
  }
  const patEntries = rawEntries.filter((e) => e.resource?.resourceType === "Patient"), devEntries = rawEntries.filter((e) => e.resource?.resourceType === "Device");
  if (patEntries.length !== 1) throw new Error("the Bundle needs exactly one Patient");
  if (devEntries.length > 1) throw new Error("at most one Device");
  const refTo = (from: Json, ref: Json, want: Json) => {
    if (ref == null || Object.keys(ref).some((k) => k !== "reference") || resolveRef(rawEntries, from, ref.reference) !== want) throw new Error(`a reference that does not resolve to the ${want?.resource?.resourceType ?? "?"}`);
  };
  const res: Json[] = rawEntries.map((e) => {
    const { id, meta, ...r } = e.resource ?? {};
    if (meta !== undefined) {
      const shc2Profile = (() => {
        switch (r.resourceType) {
          case "Patient": return "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-patient";
          case "Device": return "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-device";
          case "Condition": return "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-condition";
          case "Procedure": return "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-procedure";
          case "MedicationStatement": return "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-medication-statement";
          case "Observation": return "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-observation";
          default: return null;
        }
      })();
      const shortProfile = PROFILE_URL(profileNameOf(e.resource) ?? "?");
      const keys = meta && typeof meta === "object" ? Object.keys(meta) : [];
      const profs = Array.isArray(meta?.profile) ? meta.profile : null;
      const okMeta =
        keys.length === 1 &&
        keys[0] === "profile" &&
        profs !== null &&
        profs.length >= 1 &&
        profs.length <= 2 &&
        profs.every((u: unknown) => u === shortProfile || (shc2Profile !== null && u === shc2Profile));
      if (!okMeta) throw new Error(`${r.resourceType}.meta other than its own profile`);
    }
    if (id !== undefined && (typeof id !== "string" || !/^[A-Za-z0-9\-.]{1,64}$/.test(id))) throw new Error(`${r.resourceType}.id is not an id`);
    if (r.resourceType === "Patient") { if (id === undefined && !r.name && !r.birthDate) throw new Error("an identity-free Patient carries an id"); return r; }
    if (r.resourceType === "Device") return r;
    refTo(e, r.subject, patEntries[0]);
    if (r.resourceType === "Condition") refTo(e, r.asserter, patEntries[0]);
    if (r.resourceType === "Observation") { if ((r.device !== undefined) !== (devEntries.length === 1)) throw new Error("Observation.device must name the Device exactly when the Bundle has one"); if (r.device !== undefined) refTo(e, r.device, devEntries[0]); }
    return { ...r, ...(r.subject ? { subject: SUBJECT } : {}), ...(r.asserter ? { asserter: SUBJECT } : {}), ...(r.device ? { device: DEVICE_REF } : {}) };
  });

  const seenDisplays = new Map<ConceptKey, string>();
  const seenTexts = new Map<ConceptKey, string>();
  /** Extract a FHIR CodeableConcept; checks fixed displays, built-in restrictions, and escape display/text consistency. */
  const cCC = (cc: Json, asObservationCode = false): CodeableConcept => {
    if (!cc || typeof cc !== "object" || Array.isArray(cc)) throw new Error("expected a CodeableConcept object");
    for (const k of Object.keys(cc)) if (k !== "coding" && k !== "text") throw new Error(`CodeableConcept.${k} is not carried`);
    const hasCoding = cc.coding !== undefined;
    const hasText = cc.text !== undefined;
    if (!hasCoding && !hasText) throw new Error("CodeableConcept must carry coding and/or text");
    if (hasText && (typeof cc.text !== "string" || !cc.text)) throw new Error("CodeableConcept.text must be a non-empty string");
    if (!hasCoding) return { text: cc.text };
    if (!Array.isArray(cc.coding) || cc.coding.length !== 1) throw new Error("expected exactly one coding");
    const raw = cc.coding[0];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("expected a Coding object");
    for (const k of Object.keys(raw)) if (k !== "system" && k !== "code" && k !== "display") throw new Error(`Coding.${k} is not carried`);
    const { system, code, display } = raw;
    const k = conceptKey(system, code);
    const official = builtinDisplay(k);
    if (official != null) {
      if (display !== undefined && display !== official) throw new Error(`${k} carries wrong display "${display}" (expected "${official}")`);
      if (hasText) throw new Error(`built-in concept ${k} carries text`);
      return { coding: [{ system, code }] };
    }
    if (isBuiltinDisplayKey(k)) {
      if (display != null) throw new Error(`built-in concept ${k} carries a display`);
      if (hasText) throw new Error(`built-in concept ${k} carries text`);
      return { coding: [{ system, code }] };
    }
    if (display != null) {
      const prev = seenDisplays.get(k);
      if (prev != null && prev !== display) throw new Error(`${k} carries two different displays`);
      seenDisplays.set(k, display);
    }
    if (hasText) {
      const prev = seenTexts.get(k);
      if (prev != null && prev !== cc.text) throw new Error(`${k} carries two different text labels`);
      seenTexts.set(k, cc.text);
    }
    const coding: [{ system: string; code: string; display?: string }] = [display != null ? { system, code, display } : { system, code }];
    return hasText ? { coding, text: cc.text } : { coding };
  };
  const isCodedOnly = (cc: CodeableConcept): cc is { coding: [{ system: string; code: string; display?: string }] } =>
    "coding" in cc && Array.isArray(cc.coding) && cc.coding.length === 1 && (cc as any).text == null;

  const pat = res.find((r) => r.resourceType === "Patient");
  for (const k of Object.keys(pat)) if (!["resourceType", "name", "birthDate"].includes(k)) throw new Error(`Patient.${k} is not carried`);
  const dev = res.find((r) => r.resourceType === "Device") ?? null;
  if (dev) {
    for (const k of Object.keys(dev)) if (!["resourceType", "deviceName", "version"].includes(k)) throw new Error(`Device.${k} is not carried`);
    if (dev.deviceName?.length !== 1 || dev.deviceName[0].type !== "user-friendly-name" || typeof dev.deviceName[0].name !== "string") throw new Error("Device needs one user-friendly deviceName");
    if (dev.version != null && (dev.version.length !== 1 || typeof dev.version[0].value !== "string")) throw new Error("Device.version must be one value");
  }

  const m: CycleLog = emptyModel();
  if (dev) m.source = { name: dev.deviceName[0].name, ...(dev.version ? { version: dev.version[0].value } : {}) };
  if (exportedAt) m.exportedAt = exportedAt;
  if (subsetted) m.reduced = true;

  const questionOfCode = new Map<string, Question>(QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]));
  const bleedSeen: { dt: DateTime; b: boolean }[] = [];
  const flowSeen: { dt: DateTime; f: string }[] = [];
  let bbt: Bbt | null = null;
  let skinTemp: SkinTemp | null = null;
  const custom = new Map<ConceptKey, {
    code: CodeableConcept;
    valueType: string;
    unit?: string;
    entries: any[];
    comps?: Map<ConceptKey, { def: CustomComponent }>;
  }>();
  const builtinOf = new Map<ConceptKey, string>(Object.entries(OBS).map(([n, c]) => [key(c), n]));
  const procByCode = new Map<ConceptKey, (typeof PROCEDURE)[number]>(PROCEDURE.map((k) => [PROCEDURE_CODE[k], k]));
  const ivByPair = new Map(Object.entries(INTERVAL_CODE).map(([k, v]) => [`${v.code} ${v.value}`, k]));

  if (pat.name || pat.birthDate) {
    if (pat.name && (pat.name.length !== 1 || !(pat.name[0].family || pat.name[0].given))) throw new Error("Patient.name must be one HumanName with family and/or given");
    m.patient = { ...(pat.name?.[0]?.family ? { family: pat.name[0].family } : {}), ...(pat.name?.[0]?.given ? { given: pat.name[0].given } : {}), ...(pat.birthDate ? { birthDate: pat.birthDate } : {}) };
  }

  const pushObs = (series: string, date: DateTime, value: any) => {
    ((m as any)[series] ??= []).push({ date, value });
  };

  for (const r of res) {
    if (r === pat || r === dev) continue;
    if (JSON.stringify(r?.subject) !== JSON.stringify(SUBJECT)) throw new Error(`${r?.resourceType} without subject resource:0`);
    if (r?.resourceType === "Observation" && JSON.stringify(r.device) !== JSON.stringify(dev ? DEVICE_REF : undefined)) throw new Error("Observation.device must reference the Device exactly when the card has one");
    if (r?.resourceType === "Condition") {
      if (JSON.stringify(r.asserter) !== JSON.stringify(SUBJECT)) throw new Error("Condition.asserter must be the Patient");
      const csC0 = r.clinicalStatus?.coding?.[0];
      const status = csC0?.code;
      if (r.clinicalStatus && (
        Object.keys(r.clinicalStatus).some((k) => k !== "coding") ||
        r.clinicalStatus.coding?.length !== 1 ||
        Object.keys(csC0 ?? {}).some((k) => k !== "system" && k !== "code" && k !== "display") ||
        csC0.system !== SYS.conditionClinical ||
        !(CONDITION_STATUS as readonly string[]).includes(status) ||
        (csC0.display !== undefined && csC0.display !== CONDITION_STATUS_DISPLAY[status as (typeof CONDITION_STATUS)[number]])
      )) throw new Error("unsupported Condition.clinicalStatus");
      const cc = cCC(r.code);
      const kind = isCodedOnly(cc) ? CONDITION_KIND_BY_KEY.get(codingToKey(cc.coding[0])) : undefined;
      (m.conditions ??= []).push({ code: kind ?? cc, ...(status ? { status } : {}), ...(r.onsetDateTime ? { onset: r.onsetDateTime } : {}) });
      continue;
    }
    if (r?.resourceType === "Procedure") {
      if (r.status !== "completed") throw new Error("Procedure status must be completed");
      const cc = cCC(r.code);
      const kind = isCodedOnly(cc) ? procByCode.get(codingToKey(cc.coding[0])) : undefined;
      const date = unstampFhirDateTime(String(r.performedDateTime));
      (m.procedures ??= []).push({ date, code: kind ?? cc });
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
      const date = unstampDateTime(String(r.effectiveDateTime));
      const cc = cCC(r.medicationCodeableConcept);
      const kind = isCodedOnly(cc) ? MEDICATION_KIND_BY_KEY.get(codingToKey(cc.coding[0])) : undefined;
      (m.medications ??= []).push({ date, code: kind ?? cc, status, ...(dose ? { dose } : {}) });
      continue;
    }
    if (r?.resourceType !== "Observation" || r.status !== "final") throw new Error(`unexpected ${r?.resourceType}`);
    const codeCC = cCC(r.code, true);
    const code = ccToKey(codeCC);
    const name = !isTextOnlyKey(code) ? builtinOf.get(code) : undefined;
    const vital = !name && !isTextOnlyKey(code) && R4_VITAL_SIGN_CODES.has(code);
    if (JSON.stringify(r.category) !== JSON.stringify(vital ? [{ coding: [{ system: VITAL_SIGNS.system, code: VITAL_SIGNS.code, display: VITAL_SIGNS.display }] }] : undefined))
      throw new Error(`${code}: category vital-signs exactly on vital-sign custom series`);
    const isTempObs = name === "bbt" || name === "skinTempDeviation" || name === "skinTempAbsolute";
    if (r.component && ((name && !isTempObs) || r.effectivePeriod)) throw new Error("component only on temp exclusions and custom readings");
    if (r.effectivePeriod) {
      const valCC = cCC(r.valueCodeableConcept);
      const valKey = ccToKey(valCC);
      const kind = isCodedOnly(codeCC) && isCodedOnly(valCC) ? ivByPair.get(`${code} ${valKey}`) : undefined;
      const iv: Interval = kind
        ? { kind: kind as any, start: String(r.effectivePeriod.start), end: String(r.effectivePeriod.end) }
        : { code: codeCC, value: valCC, start: String(r.effectivePeriod.start), end: String(r.effectivePeriod.end) };
      (m.intervals ??= []).push(iv);
      continue;
    }
    const dt = unstampDateTime(String(r.effectiveDateTime));
    const question = !isTextOnlyKey(code) ? questionOfCode.get(code) : undefined;
    if (question) {
      if (isCodedQuestion(question)) {
        const vc = cCC(r.valueCodeableConcept);
        const vk = ccToKey(vc);
        const ans = isCodedOnly(vc) ? answerNames(question).find((a) => answerKey(question, a) === vk) : undefined;
        (m.answers ??= []).push({ date: dt, question, value: ans ?? vc });
      } else {
        if (r.valueQuantity?.code !== (QUESTIONS[question] as any).unit || r.valueQuantity.unit !== r.valueQuantity.code) throw new Error(`answer to ${question} with unit ${r.valueQuantity?.code}`);
        (m.answers ??= []).push({ date: dt, question, value: r.valueQuantity.value });
      }
      continue;
    }
    if (name === "bleeding") {
      if (typeof r.valueBoolean !== "boolean") throw new Error("bleeding without valueBoolean");
      bleedSeen.push({ dt, b: r.valueBoolean });
    } else if (name === "flow") {
      const vc = cCC(r.valueCodeableConcept);
      const vk = ccToKey(vc);
      const f = isCodedOnly(vc) ? Object.keys(FLOW_VALUE).find((x) => FLOW_VALUE[x] === vk) : undefined;
      if (f) flowSeen.push({ dt, f });
      else pushObs("bleeding", dt, vc);
    } else if (name === "pain") pushObs("pain", dt, r.valueQuantity.value);
    else if (name === "symptom") {
      const vc = cCC(r.valueCodeableConcept);
      const kind = isCodedOnly(vc) ? SYMPTOM_KIND_BY_KEY.get(codingToKey(vc.coding[0])) : undefined;
      pushObs("symptoms", dt, kind ?? vc);
    }
    else if (name === "sleep") pushObs("sleep", dt, r.valueQuantity.value);
    else if (name === "volume") pushObs("volume", dt, r.valueQuantity.value);
    else if (name === "skinTempDeviation" || name === "skinTempAbsolute" || name === "bbt") {
      const unit = r.valueQuantity.code;
      let excluded = false;
      let excludeReason: (typeof EXCLUDE_REASON)[number] | CodeableConcept | undefined;
      if (r.component) {
        if (!Array.isArray(r.component) || r.component.length < 1 || r.component.length > 2) throw new Error("malformed temp exclusion component");
        for (const cp of r.component) {
          const ck = ccToKey(cCC(cp.code));
          if (ck === key(EXCLUDED_COMP) && cp.valueBoolean === true) excluded = true;
          else if (ck === key(EXCLUDE_REASON_COMP) && cp.valueCodeableConcept) {
            const rc = cCC(cp.valueCodeableConcept);
            excludeReason = (isCodedOnly(rc) ? EXCLUDE_REASON_BY_KEY.get(codingToKey(rc.coding[0])) : undefined) ?? rc;
          } else throw new Error(`unexpected temp component ${ck}`);
        }
        if (!excluded) throw new Error("temp exclusion component without reading-excluded=true");
      }
      const entryObj: TempEntry = {
        date: dt,
        value: r.valueQuantity.value,
        ...(excluded ? { excluded: true, ...(excludeReason != null ? { excludeReason } : {}) } : {}),
      };
      if (name === "bbt") {
        if (!bbt) bbt = { unit, entries: [] };
        else if (bbt.unit !== unit) throw new Error("BBT readings disagree on unit");
        bbt.entries.push(entryObj);
      } else {
        const kind = name === "skinTempDeviation" ? "deviation" : "absolute";
        if (!skinTemp) skinTemp = { kind, unit, entries: [] };
        else if (skinTemp.kind !== kind || skinTemp.unit !== unit) throw new Error("skin temperature readings disagree on kind or unit");
        skinTemp.entries.push(entryObj);
      }
    } else if (name === "pill") {
      if (typeof r.valueBoolean !== "boolean") throw new Error("pill log without valueBoolean");
      pushObs("pill", dt, r.valueBoolean ? "taken" : "missed");
    } else if (name && (CODED_SERIES as string[]).includes(name)) {
      const vc = cCC(r.valueCodeableConcept);
      const vk = ccToKey(vc);
      const s = name as (typeof CODED_SERIES)[number];
      const li = isCodedOnly(vc) ? (LEVELS[s] as readonly string[]).indexOf(vk) : -1;
      pushObs(s, dt, li >= 0 ? LEVEL_NAMES[s][li] : vc);
    } else if (name) {
      throw new Error(`${code} cannot appear as a dated fact`);
    } else {
      // custom series
      const valueKind = (x: Json) => ("valueBoolean" in x ? "boolean" : "valueCodeableConcept" in x ? "coded" : "valueQuantity" in x ? "quantity" : null);
      const valueOf = (x: Json, vt: string) => (vt === "boolean" ? x.valueBoolean : vt === "coded" ? cCC(x.valueCodeableConcept) : x.valueQuantity.value);
      const ucumOk = (q: Json) => q.unit === q.code && q.system === SYS.ucum;
      if (r.component) {
        if (valueKind(r) || !Array.isArray(r.component) || !r.component.length) throw new Error(`custom reading ${code} with components and a value of its own`);
        let c = custom.get(code);
        if (!c) { c = { code: codeCC, valueType: "components", entries: [], comps: new Map() }; custom.set(code, c); }
        if (c.valueType !== "components") throw new Error(`custom series ${code} mixes value types`);
        const seenK = new Set<string>();
        const compVals: CustomComponentValue[] = [];
        for (const x of r.component) {
          const kcCC = cCC(x.code), kc = ccToKey(kcCC), vt = valueKind(x);
          if (!vt) throw new Error(`component ${kc} of ${code} without a supported value`);
          let k = c.comps!.get(kc);
          if (!k) {
            const def: CustomComponent = vt === "quantity"
              ? { code: kcCC, valueType: "quantity", unit: x.valueQuantity.code }
              : { code: kcCC, valueType: vt as "boolean" | "coded" };
            k = { def };
            c.comps!.set(kc, k);
          }
          if (k.def.valueType !== vt || (k.def.valueType === "quantity" && (k.def.unit !== x.valueQuantity.code || !ucumOk(x.valueQuantity))) || seenK.has(kc))
            throw new Error(`component ${kc} of ${code} mixes value types or units, or repeats`);
          seenK.add(kc);
          compVals.push({ code: kcCC, value: valueOf(x, vt) });
        }
        c.entries.push({ date: dt, components: compVals } as CustomComponentsEntry);
        continue;
      }
      const valueType = valueKind(r);
      if (!valueType) throw new Error(`custom fact ${code} without a supported value`);
      let c = custom.get(code);
      if (!c) { c = { code: codeCC, valueType, unit: r.valueQuantity?.code, entries: [] }; custom.set(code, c); }
      if (c.valueType !== valueType || (valueType === "quantity" && (c.unit !== r.valueQuantity.code || r.valueQuantity.unit !== r.valueQuantity.code || r.valueQuantity.system !== SYS.ucum)))
        throw new Error(`custom series ${code} mixes value types or units`);
      c.entries.push({ date: dt, value: valueType === "boolean" ? r.valueBoolean : valueType === "coded" ? cCC(r.valueCodeableConcept) : r.valueQuantity.value });
    }
  }

  // bleeding: pair flow facts with bleeding facts at each exact DateTime
  const at = new Map<DateTime, { dt: DateTime; f: number; t: number; none: number; levels: string[] }>();
  const slot = (dt: DateTime) => { let x = at.get(dt); if (!x) at.set(dt, (x = { dt, f: 0, t: 0, none: 0, levels: [] })); return x; };
  for (const x of bleedSeen) { const g = slot(x.dt); if (x.b) g.t++; else g.f++; }
  for (const x of flowSeen) { const g = slot(x.dt); if (x.f === "flow-none") g.none++; else g.levels.push(x.f); }
  for (const g of at.values()) {
    if (g.none > g.f) throw new Error(`a flow-none fact without a false bleeding fact on ${datePart(g.dt)}`);
    if (g.levels.length > g.t) throw new Error(`a flow fact without a true bleeding fact on ${datePart(g.dt)}`);
    const states: Bleeding[] = [...Array(g.none).fill("flow-none"), ...Array(g.f - g.none).fill("no-bleeding"), ...(g.levels as Bleeding[]), ...Array(g.t - g.levels.length).fill("bleeding")];
    for (const st of states) { if (!BLEEDING.includes(st)) throw new Error(`bad bleeding state ${st}`); pushObs("bleeding", g.dt, st); }
  }

  if (bbt) m.bbt = bbt;
  if (skinTemp) m.skinTemp = skinTemp;
  if (custom.size) {
    m.custom = [...custom.values()].map((c) => {
      if (c.valueType === "components") return { code: c.code, valueType: "components" as const, components: [...c.comps!.values()].map((x) => x.def), entries: c.entries };
      if (c.valueType === "boolean") return { code: c.code, valueType: "boolean" as const, entries: c.entries };
      if (c.valueType === "coded") return { code: c.code, valueType: "coded" as const, entries: c.entries };
      return { code: c.code, valueType: "quantity" as const, unit: c.unit!, entries: c.entries };
    });
  }

  const errs = errors(m);
  if (errs.length) throw new Error(`the Bundle maps to an invalid model: ${errs[0].path}: ${errs[0].message}`);
  return normalize(m);
}

/** Facts in a Bundle by Observation.code key (for reports and tests). */
export function factsByCode(bundle: Json): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of bundle.entry) {
    const cc = e.resource?.code;
    if (!cc) continue;
    const c = cc.coding?.[0];
    const k = c ? conceptKey(c.system, c.code) : textOnlyKey(cc.text);
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
}
