/**
 * shapes.ts — what each resource toBundle emits may contain, as rules on element
 * paths. Everything is read from vocab.ts / model.ts (codes, systems, displays,
 * tables, units, ranges, limits) at generation time; the few facts that exist only
 * as literals in to-bundle.ts are collected in RESTATED, and profiles.test.ts checks
 * each of them against toBundle's output.
 *
 * The closure rule lives in make-profiles.ts: an element with no rule here (and no
 * descendant with a rule) is generated as max 0. So a shape lists only what the
 * decoder can write.
 */
import {
  BBT_RANGE, BUILTIN_CONDITIONS, COVERAGE_COMPONENT, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CODED_SERIES, CONDITION_STATUS, COVERAGE_SERIES, COVERAGE_VALUE, EXCLUDE_REASON_KEY, FLOW_VALUE,
  INTERVAL_CODE, LEVELS, LIMITS, OBS, PROCEDURE_CODE, QUESTIONS, QUESTION_NAMES, SKIN_TEMP_RANGE, SLEEP_MAX_MIN, SOURCE_NAME_MAX, SOURCE_VERSION_MAX,
  SYS, VITAL_SIGNS, VOLUME_MAX_ML, answerKey, answerNames, conceptKey, coverageSeriesKey, isCodedQuestion, parseConcept, type Code, type ConceptKey,
} from "../model.ts";
import { DEVICE_REF, SUBJECT, SUBSETTED } from "../to-bundle.ts";

export const BASE_URL = "https://joshuamandel.com/shc2-poc";
export const SD_URL = (name: string) => `${BASE_URL}/StructureDefinition/${name}`;
export const VS_URL = (name: string) => `${BASE_URL}/ValueSet/${name}`;
export const PREFIX = "cycle-year-";

export interface Rule {
  min?: number;
  max?: string;
  /** Narrowed types (choice elements). */
  types?: string[];
  /** A fixed primitive value (fixed[x] of the element's type). */
  fixed?: string | boolean;
  binding?: { strength: "required" | "extensible" | "preferred"; valueSet: string };
  maxLength?: number;
  minValue?: number;
  maxValue?: number;
  /** Closed slicing by profile (Bundle.entry). */
  slices?: { name: string; min: number; max: string; profile: string }[];
}
export interface Shape {
  name: string;
  title: string;
  type: "Bundle" | "Patient" | "Device" | "Observation" | "MedicationStatement" | "Procedure" | "Condition";
  description: string;
  /** The model part it carries (for the index and PROFILES.md). */
  model: string;
  rules: Record<string, Rule>;
  invariants: string[];
  /** Fast pre-test for slicing: the fixed Observation.code, if any (derived again from the SD by the checker). */
}
export interface ValueSetSpec { name: string; title: string; description: string; concepts: ConceptKey[] }

/* ---- facts that are literals in to-bundle.ts (checked by profiles.test.ts) ---- */
export const RESTATED = {
  observationStatus: "final",
  procedureStatus: "completed",
  medicationStatus: { taken: "completed", "not-taken": "not-taken" } as Record<string, string>,
  deviceNameType: "user-friendly-name",
  bundleType: "collection",
  painUnit: "{score}",
  sleepUnit: "min",
  volumeUnit: "mL",
  patientIdWithoutIdentity: "0",
  fullUrlPattern: "resource:N",
  /** Every Observation carries the device reference when the card names a source (the window and coverage statements too). */
  deviceOnEveryObservation: true,
};

/* ---- value sets ---- */
/** The words the site uses for the three interval states (its terminology says "breastfeeding", not "lactation"). */
const WORD = { contraception: "contraception", pregnancy: "pregnancy", lactation: "breastfeeding" } as const;
const cap1 = (s: string) => s[0].toUpperCase() + s.slice(1);
const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
export const VALUE_SETS: ValueSetSpec[] = [
  { name: "flow", title: "Menstrual flow categories", description: "The flow values the model's bleeding states write (FLOW_VALUE).", concepts: Object.values(FLOW_VALUE) },
  { name: "exclude-reasons", title: "Temperature exclusion reasons", description: "Built-in disturbance/exclusion reasons for BBT and skin temperature readings (preferred; any concept is allowed).", concepts: Object.values(EXCLUDE_REASON_KEY) },
  { name: "logging-completeness", title: "Logging-completeness statuses", description: "The value of a coverage statement (COVERAGE_VALUE).", concepts: Object.values(COVERAGE_VALUE) },
  { name: "temperature-unit", title: "Temperature units", description: "The UCUM units of BBT and skin temperature (the units of BBT_RANGE).", concepts: Object.keys(BBT_RANGE).map((u) => conceptKey(SYS.ucum, u)) },
  { name: "medication-status", title: "Medication statement statuses", description: "taken and not-taken, as MedicationStatement.status.", concepts: Object.values(RESTATED.medicationStatus).map((c) => conceptKey("http://hl7.org/fhir/CodeSystem/medication-statement-status", c)) },
  { name: "condition-status", title: "Condition clinical statuses the person can state", description: "CONDITION_STATUS as condition-clinical codes.", concepts: CONDITION_STATUS.map((c) => conceptKey(SYS.conditionClinical, c)) },
  { name: "symptoms", title: "Built-in symptoms", description: "The built-in symptom table (preferred; any concept is allowed).", concepts: BUILTIN_SYMPTOMS.map((e) => e.id) },
  { name: "medications", title: "Built-in medications", description: "The built-in medication table (preferred; any concept is allowed).", concepts: BUILTIN_MEDICATIONS.map((e) => e.id) },
  { name: "conditions", title: "Built-in conditions", description: "The built-in condition table (preferred; any concept is allowed).", concepts: BUILTIN_CONDITIONS.map((e) => e.id) },
  { name: "procedures", title: "Built-in procedures", description: "The built-in procedure table (preferred; any concept is allowed).", concepts: Object.values(PROCEDURE_CODE) },
  { name: "coverage-series", title: "Series a coverage statement names", description: "The built-in series names of COVERAGE_SERIES as concepts (preferred; a custom series is named by its own code).", concepts: COVERAGE_SERIES.map((s) => coverageSeriesKey(s)) },
  ...CODED_SERIES.map((s): ValueSetSpec => ({ name: kebab(s), title: `Built-in ${s} values`, description: `The built-in levels of ${s} (preferred; any concept is allowed).`, concepts: [...new Set(LEVELS[s] as readonly string[])] })),
  ...(["contraception", "pregnancy", "lactation"] as const).map((n): ValueSetSpec => ({
    name: `${WORD[n]}-values`, title: `Built-in ${WORD[n]} states`, description: `The built-in interval kinds coded with ${n === "contraception" ? "LOINC 8659-5" : OBS[n].code} (preferred; any concept is allowed).`,
    concepts: Object.values(INTERVAL_CODE).filter((x) => x.code === conceptKey(OBS[n].system, OBS[n].code)).map((x) => x.value),
  })),
  ...QUESTION_NAMES.filter(isCodedQuestion).map((q): ValueSetSpec => ({ name: `answers-${q}`, title: `Answers to ${q}`, description: `The built-in answers to ${q} (preferred; any concept is allowed).`, concepts: answerNames(q).map((a) => answerKey(q, a)!) })),
];
const vs = (name: string, strength: "required" | "preferred" = "preferred") => ({ strength, valueSet: VS_URL(PREFIX + name) });

/* ---- rule builders ---- */
type Rules = Record<string, Rule>;
const one = { min: 1, max: "1" };
const fix = (v: string | boolean): Rule => ({ min: 1, max: "1", fixed: v });
/** A CodeableConcept with one coding: fixed (with its display or none), or any concept with an optional label. */
function cc(p: string, o: { fixed?: Code; label?: boolean; binding?: Rule["binding"]; min?: number; max?: string } = {}): Rules {
  const r: Rules = { [p]: { min: o.min ?? 1, max: o.max ?? "1", ...(o.binding ? { binding: o.binding } : {}) }, [`${p}.coding`]: { ...one } };
  if (o.fixed) {
    r[`${p}.coding.system`] = fix(o.fixed.system);
    r[`${p}.coding.code`] = fix(o.fixed.code);
    if (o.fixed.display) r[`${p}.coding.display`] = fix(o.fixed.display);
  } else {
    r[`${p}.coding.system`] = { ...one, maxLength: LIMITS.systemMaxChars };
    r[`${p}.coding.code`] = { ...one, maxLength: LIMITS.codeMaxChars };
    if (o.label) r[`${p}.coding.display`] = { min: 0, max: "1", maxLength: LIMITS.labelMaxChars };
  }
  return r;
}
const concept = (k: ConceptKey): Code => parseConcept(k);
/** A reference: only `reference`, in any form that resolves within the Bundle (cy-b-references); the decoder writes `reference` (resource:0, resource:1). */
const ref = (p: string, reference: string, min = 1): Rules => { void reference; return { [p]: { min, max: "1" }, [`${p}.reference`]: { ...one } }; };
function qty(p: string, o: { unit?: string; unitBinding?: Rule["binding"]; minValue?: number; maxValue?: number }): Rules {
  return {
    [p]: { ...one, ...(p.endsWith("[x]") ? { types: ["Quantity"] } : {}) },
    [`${p}.value`]: { ...one, ...(o.minValue != null ? { minValue: o.minValue } : {}), ...(o.maxValue != null ? { maxValue: o.maxValue } : {}) },
    [`${p}.unit`]: o.unit ? fix(o.unit) : { ...one, maxLength: LIMITS.unitMaxChars },
    [`${p}.system`]: fix(SYS.ucum),
    [`${p}.code`]: o.unit ? fix(o.unit) : { ...one, maxLength: LIMITS.unitMaxChars, ...(o.unitBinding ? { binding: o.unitBinding } : {}) },
  };
}
const period = (p: string): Rules => ({ [p]: { ...one, types: ["Period"] }, [`${p}.start`]: { ...one }, [`${p}.end`]: { ...one } });

/**
 * The date rules, in one place: a dated fact's effectiveDateTime (a day, or a day with a time
 * of day and offset: cy-time) and a Period's start and end (days: cy-day).
 */
export const DATE_RULE = { dated: "cy-time", period: "cy-day" } as const;

/** Common to every Observation toBundle writes. */
function observation(o: { code: Rules; effective: "dateTime" | "Period"; value?: Rules; category?: "fixed" | "when-vital"; component?: Rules; dateRule?: string }): { rules: Rules; invariants: string[] } {
  const rules: Rules = {
    "Observation.status": fix(RESTATED.observationStatus),
    ...o.code,
    ...ref("Observation.subject", SUBJECT.reference),
    ...(o.effective === "dateTime" ? { "Observation.effective[x]": { ...one, types: ["dateTime"] } } : period("Observation.effective[x]")),
    ...(o.value ?? {}),
    ...ref("Observation.device", DEVICE_REF.reference, 0),
    ...(o.component ?? {}),
  };
  if (o.category) Object.assign(rules, cc("Observation.category", { fixed: VITAL_SIGNS, min: o.category === "fixed" ? 1 : 0 }));
  const invariants = ["cy-coding", "cy-label", o.effective === "dateTime" ? DATE_RULE.dated : DATE_RULE.period];
  return { rules, invariants };
}
const obsCode = (c: Code) => cc("Observation.code", { fixed: c });
const valueCC = (binding?: Rule["binding"], label = true) => ({ ...cc("Observation.value[x]", { label, binding }), "Observation.value[x]": { ...one, types: ["CodeableConcept"], ...(binding ? { binding } : {}) } });
const valueBool: Rules = { "Observation.value[x]": { ...one, types: ["boolean"] } };

/* ---- the shapes ---- */
export const SHAPES: Shape[] = [];
const add = (s: Omit<Shape, "name"> & { name: string }) => { SHAPES.push({ ...s, name: PREFIX + s.name }); };

// Bundle: built below, once every entry profile is known.

add({
  name: "patient", title: "Patient", type: "Patient", model: "patient",
  description: 'The person: a name (family and up to three given names) and/or a birth date; without either, the identity-free Patient {"id": "0"}.',
  rules: {
    "Patient.name": { min: 0, max: "1" },
    "Patient.name.family": { min: 0, max: "1", maxLength: LIMITS.patientNameMaxChars },
    "Patient.name.given": { min: 0, max: String(LIMITS.patientGivenMax), maxLength: LIMITS.patientNameMaxChars },
    "Patient.birthDate": { min: 0, max: "1" },
  },
  invariants: ["cy-patient-id", "cy-name-part", "cy-name-text", "cy-birthdate"],
});
add({
  name: "device", title: "Source app", type: "Device", model: "source",
  description: "The app or device the data came from: one user-friendly name and an optional version.",
  rules: {
    "Device.deviceName": { ...one },
    "Device.deviceName.name": { ...one, maxLength: SOURCE_NAME_MAX },
    "Device.deviceName.type": fix(RESTATED.deviceNameType),
    "Device.version": { min: 0, max: "1" },
    "Device.version.value": { ...one, maxLength: SOURCE_VERSION_MAX },
  },
  invariants: ["cy-name-text"],
});

{
  const w = observation({ code: obsCode(OBS.window), effective: "Period" });
  add({ name: "window", title: "Tracking window", type: "Observation", model: "start, days", description: "The window the card covers: its first and last day.", rules: w.rules, invariants: [...w.invariants, "cy-window"] });
  const cv = observation({
    code: obsCode(OBS.coverage), effective: "Period", value: valueCC(vs("logging-completeness", "required"), false),
    component: {
      "Observation.component": { ...one },
      ...cc("Observation.component.code", { fixed: COVERAGE_COMPONENT }),
      ...cc("Observation.component.value[x]", { label: true, binding: vs("coverage-series") }),
      "Observation.component.value[x]": { ...one, types: ["CodeableConcept"], binding: vs("coverage-series") },
    },
  });
  add({ name: "coverage", title: "Logging-completeness statement", type: "Observation", model: "coverage", description: "How completely one series (or all) was logged over a range of days.", rules: cv.rules, invariants: cv.invariants });
}

// built-in per-day series, by the renderer to-bundle.ts uses for each
const tempExcludeComp: Rules = {
  "Observation.component": { min: 0, max: "2" },
  ...cc("Observation.component.code", { label: false }),
  "Observation.component.value[x]": { ...one, types: ["boolean", "CodeableConcept"] },
  "Observation.component.value[x]:valueBoolean": { min: 0, max: "1", fixed: true },
  ...cc("Observation.component.value[x]:valueCodeableConcept", { label: true, min: 0, binding: vs("exclude-reasons") }),
};
type PerDay = { key: keyof typeof OBS; title: string; model: string; value: Rules; invariants?: string[]; category?: "fixed"; component?: Rules; dateRule?: string };
const PER_DAY: PerDay[] = [
  { key: "bleeding", title: "Menstrual bleeding", model: "bleeding (yes/no)", value: valueBool },
  { key: "flow", title: "Menstrual flow", model: "bleeding (flow states)", value: valueCC(vs("flow", "required"), false) },
  { key: "volume", title: "Measured menstrual fluid volume", model: "volume", value: qty("Observation.value[x]", { unit: RESTATED.volumeUnit, minValue: 0, maxValue: VOLUME_MAX_ML }), invariants: ["cy-integer"] },
  { key: "pain", title: "Pain score", model: "pain", value: qty("Observation.value[x]", { unit: RESTATED.painUnit, minValue: 0, maxValue: 10 }), invariants: ["cy-integer"] },
  { key: "symptom", title: "Symptom", model: "symptoms", value: valueCC(vs("symptoms")) },
  { key: "bbt", title: "Basal body temperature", model: "bbt",
    value: qty("Observation.value[x]", { unitBinding: vs("temperature-unit", "required") }), component: tempExcludeComp,
    invariants: ["cy-quantity-unit", "cy-hundredths", "cy-bbt-range", "cy-component-codes", "cy-temp-exclude"] },
  ...(["skinTempDeviation", "skinTempAbsolute"] as const).map((key): PerDay => ({
    key, title: key === "skinTempDeviation" ? "Skin temperature deviation" : "Nightly skin temperature", model: `skinTemp (${key === "skinTempDeviation" ? "deviation" : "absolute"})`,
    value: qty("Observation.value[x]", { unitBinding: vs("temperature-unit", "required") }), component: tempExcludeComp,
    invariants: ["cy-quantity-unit", "cy-hundredths", `cy-skin-${key === "skinTempDeviation" ? "deviation" : "absolute"}-range`, "cy-component-codes", "cy-temp-exclude"],
  })),
  ...CODED_SERIES.map((s): PerDay => ({ key: s, title: s, model: s, value: valueCC(vs(kebab(s))) })),
  { key: "sleep", title: "Sleep duration", model: "sleep", value: qty("Observation.value[x]", { unit: RESTATED.sleepUnit, minValue: 0, maxValue: SLEEP_MAX_MIN }), invariants: ["cy-integer"] },
  { key: "pill", title: "Contraceptive pill log", model: "pill", value: valueBool },
];
for (const d of PER_DAY) {
  const o = observation({ code: obsCode(OBS[d.key]), effective: "dateTime", value: d.value, category: d.category, component: d.component, dateRule: d.dateRule });
  add({ name: kebab(d.key), title: d.title, type: "Observation", model: d.model, description: `A ${d.title.toLowerCase()} fact: one per entry of the model's ${d.model}, dated by its day and, when it has one, its time.`, rules: o.rules, invariants: [...o.invariants, ...(d.invariants ?? [])] });
}
// screening answers, one profile per question
for (const q of QUESTION_NAMES) {
  const Q = QUESTIONS[q] as any;
  const value = isCodedQuestion(q) ? valueCC(vs(`answers-${q}`)) : qty("Observation.value[x]", { unit: Q.unit, minValue: Q.range[0], maxValue: Q.range[1] });
  const o = observation({ code: obsCode(concept(Q.code)), effective: "dateTime", value });
  add({ name: `answer-${q}`, title: `Answer: ${q}`, type: "Observation", model: `answers (${q})`, description: `The person's answer to ${q}, dated by the day (and time, when known) it was given.`, rules: o.rules, invariants: [...o.invariants, ...(isCodedQuestion(q) ? [] : ["cy-integer"])] });
}
// intervals: the three built-in interval codes, and custom intervals
for (const n of ["contraception", "pregnancy", "lactation"] as const) {
  // names as to-bundle.ts profileNameOf gives them (lactation → breastfeeding-interval)
  const o = observation({ code: obsCode(OBS[n]), effective: "Period", value: valueCC(vs(`${WORD[n]}-values`)) });
  add({ name: `${n === "lactation" ? "breastfeeding" : n}-interval`, title: `${cap1(WORD[n])} interval`, type: "Observation", model: `intervals (${WORD[n]})`, description: `A ${WORD[n]} state over a range of days.`, rules: o.rules, invariants: o.invariants });
}
{
  const o = observation({ code: cc("Observation.code", { label: true }), effective: "Period", value: valueCC() });
  add({ name: "custom-interval", title: "Custom interval", type: "Observation", model: "intervals ({code, value})", description: "Any coded state over a range of days, under a code that is not built in and not a vital sign.", rules: o.rules, invariants: [...o.invariants, "cy-not-reserved", "cy-interval-not-vital"] });
}
// custom series, one profile per shape
{
  const customObs = (value: Rules | undefined, component?: Rules) => observation({ code: cc("Observation.code", { label: true }), effective: "dateTime", value, component, category: "when-vital" });
  const common = ["cy-not-reserved", "cy-vital-category", "cy-vital-shape"];
  const b = customObs(valueBool);
  add({ name: "custom-boolean", title: "Custom boolean series", type: "Observation", model: "custom (boolean)", description: "A yes/no fact of a card-declared series: one per entry, dated by its day and, when it has one, its time.", rules: b.rules, invariants: [...b.invariants, ...common] });
  const c = customObs(valueCC());
  add({ name: "custom-coded", title: "Custom coded series", type: "Observation", model: "custom (coded)", description: "A coded fact of a card-declared series: one per concept entry, dated by its day and, when it has one, its time.", rules: c.rules, invariants: [...c.invariants, ...common] });
  const qv = customObs(qty("Observation.value[x]", {}));
  add({ name: "custom-quantity", title: "Custom quantity series", type: "Observation", model: "custom (quantity)", description: "A measurement of a card-declared quantity series, one per entry (any UCUM unit).", rules: qv.rules, invariants: [...qv.invariants, ...common, "cy-quantity-unit", "cy-decimals"] });
  const comp: Rules = {
    "Observation.component": { min: 1, max: String(LIMITS.maxComponents) },
    ...cc("Observation.component.code", { label: true }),
    "Observation.component.value[x]": { ...one, types: ["boolean", "CodeableConcept", "Quantity"] },
    // a choice of several types is closed per type (R4 type slices)
    "Observation.component.value[x]:valueBoolean": { min: 0, max: "1" },
    ...cc("Observation.component.value[x]:valueCodeableConcept", { label: true, min: 0 }),
    ...qty("Observation.component.value[x]:valueQuantity", {}),
    "Observation.component.value[x]:valueQuantity": { min: 0, max: "1" },
  };
  const r = customObs(undefined, comp);
  add({ name: "custom-reading", title: "Custom reading with components", type: "Observation", model: "custom (components)", description: "A reading of a card-declared series, one per entry, with one component per recorded value (blood pressure, an app's multi-part check-in).", rules: r.rules, invariants: [...r.invariants, ...common, "cy-component-codes", "cy-quantity-unit", "cy-decimals"] });
}
add({
  name: "medication", title: "Medication taken or not taken", type: "MedicationStatement", model: "medications",
  description: "One statement per medication entry: completed (taken) or not-taken, dated by its day and, when it has one, its time, with an optional exact dose.",
  rules: {
    "MedicationStatement.status": { ...one, binding: vs("medication-status", "required") },
    ...cc("MedicationStatement.medication[x]", { label: true }),
    "MedicationStatement.medication[x]": { ...one, types: ["CodeableConcept"], binding: vs("medications") },
    ...ref("MedicationStatement.subject", SUBJECT.reference),
    "MedicationStatement.effective[x]": { ...one, types: ["dateTime"] },
    "MedicationStatement.dosage": { min: 0, max: "1" },
    "MedicationStatement.dosage.doseAndRate": { ...one },
    ...qty("MedicationStatement.dosage.doseAndRate.dose[x]", {}),
  },
  invariants: ["cy-coding", "cy-label", DATE_RULE.dated, "cy-quantity-unit", "cy-med-dose"],
});
add({
  name: "procedure", title: "Procedure", type: "Procedure", model: "procedures",
  description: "A completed procedure, dated to the day (and time, when known) inside the window, or as precisely as known before it.",
  rules: {
    "Procedure.status": fix(RESTATED.procedureStatus),
    ...cc("Procedure.code", { label: true, binding: vs("procedures") }),
    ...ref("Procedure.subject", SUBJECT.reference),
    "Procedure.performed[x]": { ...one, types: ["dateTime"] },
  },
  invariants: ["cy-coding", "cy-label", "cy-partial-date"],
});
add({
  name: "condition", title: "Reported condition", type: "Condition", model: "conditions",
  description: "A condition the person reports, with an optional stated status (active, resolved) and onset.",
  rules: {
    ...cc("Condition.clinicalStatus", { min: 0, binding: vs("condition-status", "required") }),
    "Condition.clinicalStatus.coding.system": fix(SYS.conditionClinical),
    ...cc("Condition.code", { label: true, binding: vs("conditions") }),
    ...ref("Condition.subject", SUBJECT.reference),
    "Condition.onset[x]": { min: 0, max: "1", types: ["dateTime"] },
    ...ref("Condition.asserter", SUBJECT.reference),
  },
  invariants: ["cy-coding", "cy-label", "cy-partial-date"],
});

/** Entry slices: how many of each profile a Bundle may hold. */
const SLICE_COUNTS: Record<string, [number, string]> = { [`${PREFIX}patient`]: [1, "1"], [`${PREFIX}device`]: [0, "1"], [`${PREFIX}window`]: [1, "1"] };
add({
  name: "bundle", title: "cycle-year Bundle", type: "Bundle", model: "the whole card",
  description: "What a cycle-year codec emits: a collection Bundle of exactly these profiles, tagged SUBSETTED when the card was reduced.",
  rules: {
    "Bundle.id": { min: 0, max: "1" },
    "Bundle.meta": { min: 0, max: "1" },
    "Bundle.meta.tag": { min: 0, max: "1" },
    "Bundle.meta.tag.system": fix(SUBSETTED.system),
    "Bundle.meta.tag.code": fix(SUBSETTED.code),
    "Bundle.meta.tag.display": { min: 0, max: "1", fixed: SUBSETTED.display },
    "Bundle.meta.profile": { min: 0, max: "1", fixed: SD_URL(`${PREFIX}bundle`) },
    "Bundle.type": fix(RESTATED.bundleType),
    "Bundle.entry": { min: 2, max: "*", slices: SHAPES.map((s) => ({ name: s.name.slice(PREFIX.length), min: SLICE_COUNTS[s.name]?.[0] ?? 0, max: SLICE_COUNTS[s.name]?.[1] ?? "*", profile: SD_URL(s.name) })) },
    "Bundle.entry.fullUrl": { ...one },
    "Bundle.entry.resource": { ...one },
  },
  invariants: ["cy-b-fullurl", "cy-b-references", "cy-b-in-window", "cy-b-bleeding-flow", "cy-b-flow-count", "cy-b-coverage-overlap", "cy-b-interval-merge", "cy-b-components", "cy-b-bbt", "cy-b-skin", "cy-b-custom-shape", "cy-b-labels", "cy-b-limits"],
});

/**
 * Addressing, which carries no meaning, is open: Resource.id on every resource (any id) and
 * meta.profile naming exactly the resource's own profile. Everything else in meta stays closed.
 */
export const ADDRESSING: string[] = [];
for (const s of SHAPES) {
  if (s.type === "Bundle") continue;
  s.rules[`${s.type}.id`] = { min: 0, max: "1" };
  s.rules[`${s.type}.meta`] = { min: 0, max: "1" };
  s.rules[`${s.type}.meta.profile`] = { min: 1, max: "1", fixed: SD_URL(s.name) };
  ADDRESSING.push(`${s.name} ${s.type}.id`);
}
ADDRESSING.push(`${PREFIX}bundle Bundle.id`);
export const shape = (name: string) => SHAPES.find((s) => s.name === name);
