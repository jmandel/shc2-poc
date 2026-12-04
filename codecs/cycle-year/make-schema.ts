/**
 * make-schema.ts — derives model.schema.json (JSON Schema 2020-12), the published
 * example models and the generated sections of MODEL.md.
 *
 * Sources, so nothing can drift:
 * - model.d.ts (the normative types): object fields, optionality, nullability,
 *   every description, title and example, and the members and meanings of every
 *   enumeration. A small reader for that one file is below.
 * - model.ts / vocab.ts (what validate() uses): limits, patterns, enumeration
 *   order, built-in tables and reserved codes.
 * Every place the two meet is checked here: field names and optionality, enum
 * members (in order), `@minimum`/`@maximum`/`@maxLength`/`@maxItems` tags and
 * `@code` tags. Any disagreement throws, so `bun test` fails.
 *
 *   bun make-schema.ts --write    writes the schema, examples/ and MODEL.md sections
 *   bun make-schema.ts            reports whether the files are current
 */
import {
  BLEEDING, BUILTIN_CONCEPTS, BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CONDITION_STATUS, COVERAGE_SERIES, COVERAGE_STATUS,
  ENERGY, EXCLUDE_REASON, INTERVAL_CODE, INTERVAL_KIND, LIMITS, MAX_DAYS, MAX_FACTS, MAX_START, MED_STATUS, MIN_START, MOOD, MUCUS, OBS, OVULATION_TEST,
  PILL_LOG, PROCEDURE, PROCEDURE_CODE, QUESTIONS, QUESTION_NAMES, R4_VITAL_SIGN_CODES, RESERVED_SERIES_CODES, SEX, SKIN_TEMP_KIND,
  SKIN_TEMP_RANGE, BBT_RANGE, SLEEP_MAX_MIN, SOURCE_NAME_MAX, SOURCE_VERSION_MAX, SYS, TEST_RESULT, VOLUME_MAX_ML, WELL_KNOWN_SYSTEMS,
  answerKey, answerNames, conceptKey, isCodedQuestion, normalize, type CycleYear,
} from "./model.ts";

export const SCHEMA_ID = "https://joshuamandel.com/shc2-poc/codecs/cycle-year/model.schema.json";
export const TYPES_URL = "https://joshuamandel.com/shc2-poc/codecs/cycle-year/model.d.ts";
const DIR = import.meta.dir;

/* ------------------------------------------------------------------ */
/* Reader for model.d.ts                                               */
/* ------------------------------------------------------------------ */

export interface Doc { text: string; tags: [string, string][] }
export interface Field { name: string; optional: boolean; type: string; doc: Doc }
export interface Member { value: string; doc: Doc }
export interface Decl { kind: "type" | "interface"; name: string; doc: Doc; fields?: Field[]; members?: Member[]; expr?: string }

function parseDoc(raw: string): Doc {
  const body = raw.split("\n").map((l) => l.replace(/^\s*\*\s?/, "")).join("\n").trim();
  const at = body.search(/(^|\s)@\w/);
  const text = (at < 0 ? body : body.slice(0, at)).replace(/\s+/g, " ").trim();
  const tags: [string, string][] = [];
  if (at >= 0) for (const m of body.slice(at).matchAll(/@(\w+)\s+([^@]*)/g)) tags.push([m[1], m[2].replace(/\s+/g, " ").trim()]);
  return { text, tags };
}

/** Reads the declarations of model.d.ts: every `export type` and `export interface` with its TSDoc. */
export function readTypes(src: string): Map<string, Decl> {
  const out = new Map<string, Decl>();
  const re = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*export (type|interface) (\w+)(<[^>]*>)?\s*(=|\{)/g;
  for (const m of src.matchAll(re)) {
    const [, rawDoc, kind, name] = m;
    const doc = parseDoc(rawDoc);
    const rest = src.slice(m.index! + m[0].length);
    if (kind === "interface") {
      const body = rest.slice(0, rest.search(/\n\}/));
      const fields: Field[] = [];
      for (const f of body.matchAll(/\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*(\w+)(\?)?:\s*([^;]+);/g))
        fields.push({ name: f[2], optional: !!f[3], type: f[4].replace(/\s+/g, " ").trim(), doc: parseDoc(f[1]) });
      out.set(name, { kind: "interface", name, doc, fields });
    } else {
      const body = /^((?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/|[^;])*);/.exec(rest)![1];
      const members: Member[] = [];
      for (const x of body.matchAll(/(?:\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*)?\|\s*"([^"]*)"/g)) members.push({ value: x[2], doc: parseDoc(x[1] ?? "") });
      out.set(name, { kind: "type", name, doc, ...(members.length ? { members } : { expr: body.replace(/\s+/g, " ").trim() }) });
    }
  }
  return out;
}

export const TYPES_PATH = `${DIR}/model.d.ts`;
let TYPES: Map<string, Decl>;
const decl = (name: string): Decl => {
  const d = TYPES.get(name);
  if (!d) throw new Error(`make-schema: model.d.ts has no declaration ${name}`);
  return d;
};
const tag = (doc: Doc, t: string) => doc.tags.filter(([k]) => k === t).map(([, v]) => v);
const fail = (msg: string): never => { throw new Error(`make-schema: model.d.ts and model.ts disagree: ${msg}`); };

/* ------------------------------------------------------------------ */
/* Schema builders                                                      */
/* ------------------------------------------------------------------ */

type S = Record<string, any>;
const ref = (name: string): S => ({ $ref: `#/$defs/${name}` });
const NULL_DAY: S = { type: "null", description: "Not recorded on this day." };
const firstSentence = (t: string) => { const m = /^(.+?\.)(\s|$)/.exec(t); return (m ? m[1] : t).replace(/\.$/, ""); };
const annotate = (doc: Doc): S => {
  const ex = tag(doc, "example").map((e) => JSON.parse(e));
  return { title: firstSentence(doc.text), description: doc.text, ...(ex.length ? { examples: ex } : {}) };
};
const acceptsNull = (s: S) => s.type === "null" || (Array.isArray(s.type) && s.type.includes("null")) || (s.anyOf ?? []).some((x: S) => x.type === "null");
const withNull = (s: S): S => {
  if (acceptsNull(s)) return s;
  if (typeof s.type === "string" && !s.$ref && !s.oneOf && !s.anyOf && !s.allOf) return { ...s, type: [s.type, "null"] };
  return { anyOf: [s, { type: "null" }] };
};

/** Limit tags must match a keyword value in the property's schema (following one $ref). */
function checkLimitTags(where: string, doc: Doc, s: S, defs: S) {
  for (const kw of ["minimum", "maximum", "maxLength", "maxItems"]) for (const v of tag(doc, kw)) {
    const found: number[] = [];
    const walk = (x: any, depth: number) => {
      if (!x || typeof x !== "object") return;
      if (typeof x[kw] === "number") found.push(x[kw]);
      if (x.$ref && depth < 2) walk(defs[x.$ref.split("/").pop()], depth + 1);
      for (const [k, y] of Object.entries(x)) if (k !== "$ref") walk(y, depth);
    };
    walk(s, 0);
    if (!found.includes(Number(v))) fail(`${where} has @${kw} ${v}, the schema derived from model.ts has ${found.length ? found.join(", ") : "none"}`);
  }
}

/** An object schema for an interface: fields, optionality and docs from model.d.ts, value schemas from the caller. */
function obj(iface: string, props: Record<string, S>, defs: S, extra: S = {}): S {
  const d = decl(iface);
  if (d.kind !== "interface") fail(`${iface} is not an interface`);
  const names = d.fields!.map((f) => f.name);
  const missing = names.filter((n) => !(n in props)), unknown = Object.keys(props).filter((n) => !names.includes(n));
  if (missing.length || unknown.length) fail(`${iface}: fields in model.d.ts without a schema: [${missing}], schema properties not in model.d.ts: [${unknown}]`);
  const properties: S = {};
  for (const f of d.fields!) {
    let s = props[f.name];
    if (/\|\s*null$/.test(f.type)) s = withNull(s);
    checkLimitTags(`${iface}.${f.name}`, f.doc, s, defs);
    properties[f.name] = { ...annotate(f.doc), ...s };
  }
  return { ...annotate(d.doc), type: "object", ...extra, properties, required: d.fields!.filter((f) => !f.optional).map((f) => f.name), additionalProperties: false };
}

/** An enumeration from a string-literal union; its members must equal `values` in order. */
function enumDef(alias: string, values: readonly string[], codeOf?: (v: string) => string | undefined): S {
  const d = decl(alias);
  const got = (d.members ?? []).map((m) => m.value);
  if (JSON.stringify(got) !== JSON.stringify([...values])) fail(`${alias} is [${got.join(", ")}], model.ts has [${values.join(", ")}]`);
  for (const m of d.members!) {
    if (!m.doc.text) fail(`${alias} "${m.value}" has no description`);
    const code = tag(m.doc, "code")[0];
    if (codeOf && code !== codeOf(m.value)) fail(`${alias} "${m.value}" has @code ${code}, model.ts has ${codeOf(m.value)}`);
  }
  return { ...annotate(d.doc), type: "string", oneOf: d.members!.map((m) => ({ const: m.value, description: m.doc.text, ...(tag(m.doc, "code")[0] ? { $comment: `concept ${tag(m.doc, "code")[0]}` } : {}) })) };
}

/** A built-in concept table: members must equal the table ids, and each description must start with the table label. */
function tableDef(alias: string, table: readonly { id: string; label: string }[]): S {
  const s = enumDef(alias, table.map((e) => e.id));
  table.forEach((e, i) => { if (!s.oneOf[i].description.startsWith(e.label)) fail(`${alias} "${e.id}" says "${s.oneOf[i].description}", vocab.ts says "${e.label}"`); });
  return s;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
const longForms = (keys: Iterable<string>) => [...keys].flatMap((k) => (/^\d+$/.test(k) ? [k, `${SYS.sct}|${k}`] : [k])).sort();

/* ------------------------------------------------------------------ */
/* The cross-field rules                                                */
/* ------------------------------------------------------------------ */

/** What validate() checks that a JSON Schema cannot express. Each is one sentence a developer can act on. */
export const CROSS_FIELD_RULES: { id: string; rule: string }[] = [
  { id: "series-length", rule: "Every per-day array (the built-in series, `bbt.values`, `skinTemp.values` and each custom series' `values`) has at most `days` entries; a shorter array leaves the remaining days not recorded." },
  { id: "day-in-window", rule: "Every day offset (`coverage`, `intervals` and `answers`) is less than `days`, and every range has `start` ≤ `end`." },
  { id: "calendar-date", rule: "`start`, and every full date in `patient.birthDate`, condition `onset` and procedure `date`, is a real calendar date (no 2026-02-30; 29 February only in leap years)." },
  { id: "not-after-window", rule: "`patient.birthDate` is not after `start`; condition onsets and procedure dates do not begin after the window's last day (`start` + `days` − 1)." },
  { id: "partial-date-before-window", rule: "A procedure dated by year or month alone must end before `start`; a procedure inside the window has a full date. Only a procedure inside the window has a `time`." },
  { id: "snomed-check-digit", rule: "A SNOMED CT id, bare or as `http://snomed.info/sct|<id>`, passes the Verhoeff check digit and is a concept id (partition 00 or 10), not a description or relationship id." },
  { id: "no-unpaired-surrogates", rule: "Codes, labels and names contain no unpaired UTF-16 surrogate (possible only through a `\\ud800`-style escape in JSON text)." },
  { id: "unique-custom-code", rule: "Each custom series has a different code." },
  { id: "quantity-magnitude", rule: `A custom quantity, quantity component, or medication dose is below ${LIMITS.quantityLimit.toLocaleString("en-US")} in magnitude as a decimal: |v| < ${LIMITS.quantityLimit.toLocaleString("en-US")} × 10^scale (and medication doses are strictly positive).` },
  { id: "entries", rule: "A reading with components written as an entry records at least one component; a temperature entry's `excludeReason` is allowed only when `excluded` is true (identical entries, and entries that disagree, are all valid: each is its own fact)." },
  { id: "component-reading", rule: "A components series has at least one component, its components have different codes, and each day's reading has exactly one entry per component, of that component's shape (null: not recorded). A component code has one shape, and as a quantity one unit, on the whole card." },
  { id: "vital-sign-profile", rule: "A custom series whose code has its own R4 vital-signs profile has that profile's shape: 8310-5 in Cel or [degF], 8867-4 and 9279-1 in /min, 2708-6 in %, 8302-2 and 9843-4 in cm or [in_i], 29463-7 in kg, g or [lb_av], 39156-5 in kg/m2 (quantity series), and 85354-9 a components series whose 8480-6 and 8462-4 components are quantities in mm[Hg]; in any R4 vital-sign series a quantity component's unit is one of %, cm, [in_i], kg, g, [lb_av], Cel, [degF], mm[Hg], /min, kg/m2, m2." },
  { id: "no-overlap-coverage", rule: "Coverage statements for the same series do not overlap; a series name and its built-in Observation code name the same series, except that a skin-temperature code names `skinTemp` only when it is the code the card's readings use (the absolute code when `skinTemp` is absolute with a reading, otherwise the deviation code) and the other code is a separate series." },
  { id: "fact-limit", rule: `The model has at most ${MAX_FACTS.toLocaleString("en-US")} facts in all (a bound on encoder and decoder work, far above real use).` },
  { id: "number-spelling", rule: "In JSON text every number is a plain integer `-?(0|[1-9][0-9]*)`: never `2.0`, `1e3` or `-0`, which JSON Schema treats as integers but `validateJson` rejects." },
];

/* ------------------------------------------------------------------ */
/* The schema                                                           */
/* ------------------------------------------------------------------ */

export function buildSchema(typesSrc?: string): S {
  TYPES = readTypes(typesSrc ?? require("node:fs").readFileSync(TYPES_PATH, "utf8"));
  const defs: S = {};

  // --- shared shapes
  const sysAlts = WELL_KNOWN_SYSTEMS.map(reEsc).join("|");
  const codeChar = "[^\\s\\x00-\\x1f\\x7f]";
  defs.ConceptKey = {
    ...annotate(decl("ConceptKey").doc), type: "string",
    oneOf: [
      { title: "SNOMED CT id", description: "A SNOMED CT concept id written bare: 6-18 digits, no leading zero (the check digit is a cross-field rule).", pattern: "^[1-9][0-9]{5,17}$" },
      { title: "system|code", description: `Any other code system: "<absolute URI>|<code>". The system is at most ${LIMITS.systemMaxChars} printable ASCII characters without spaces or "|"; the code is 1-${LIMITS.codeMaxChars} characters with single spaces only between non-space characters and no control characters.`,
        pattern: `^(?=[^|]{1,${LIMITS.systemMaxChars}}\\|)[A-Za-z][A-Za-z0-9+.-]*:[\\x21-\\x7b\\x7d\\x7e]+\\|(?=.{1,${LIMITS.codeMaxChars}}$)${codeChar}+(?: ${codeChar}+)*$` },
    ],
  };
  if (MAX_DAYS !== 400) fail("MAX_DAYS changed; update DayIndex @maximum");
  defs.DayIndex = { ...annotate(decl("DayIndex").doc), type: "integer", minimum: 0, maximum: MAX_DAYS - 1 };
  checkLimitTags("DayIndex", decl("DayIndex").doc, defs.DayIndex, defs);
  const dateTail = "(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?";
  defs.HistoryDate = { ...annotate(decl("HistoryDate").doc), type: "string", pattern: `^(19[0-9]{2}|[2-9][0-9]{3})${dateTail}$` };
  const text = (max: number): S => ({ type: "string", minLength: 1, maxLength: max, pattern: "^[^\\s\\x00-\\x1f\\x7f](?:[^\\x00-\\x1f\\x7f]*[^\\s\\x00-\\x1f\\x7f])?$" });
  defs.TimeOfDay = { ...annotate(decl("TimeOfDay").doc), type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?(?!-00:00$)[+-](0[0-9]|1[0-4]):(00|15|30|45)$" };
  const ed = decl("Entry");
  const fieldDoc = (n: string) => annotate(ed.fields!.find((f) => f.name === n)!.doc);
  /** A day in the entries form: one {value, time?} per entry. */
  const entries = (item: S): S => ({
    type: "array", description: "The day's entries (see Entry).",
    items: { title: "Entry", description: ed.doc.text, type: "object", required: ["value"], additionalProperties: false,
      properties: { value: { ...fieldDoc("value"), ...item }, time: { ...fieldDoc("time"), anyOf: [ref("TimeOfDay"), { type: "null" }] } } },
  });
  /** A per-day array of a single-valued series: each day the value, its entries, or null. */
  const perDay = (item: S): S => ({ type: "array", maxItems: MAX_DAYS, items: { anyOf: [item, NULL_DAY, entries(item)] } });
  /** A per-day array of a set series: each day the set, one entry per item occurrence, or null. */
  const perDaySet = (item: S): S => ({ type: "array", maxItems: MAX_DAYS, items: { anyOf: [{ type: "array", items: item }, NULL_DAY, entries(item)] } });
  const int = (min: number, max: number): S => ({ type: "integer", minimum: min, maximum: max });
  const coded = (alias: string): S => perDay({ anyOf: [ref(alias), ref("ConceptKey")] });

  // --- enumerations (members and meanings from model.d.ts, order from vocab.ts)
  defs.Bleeding = enumDef("Bleeding", BLEEDING);
  defs.Mucus = enumDef("Mucus", MUCUS);
  defs.OvulationTest = enumDef("OvulationTest", OVULATION_TEST);
  defs.TestResult = enumDef("TestResult", TEST_RESULT);
  defs.Sex = enumDef("Sex", SEX);
  defs.Mood = enumDef("Mood", MOOD);
  defs.Energy = enumDef("Energy", ENERGY);
  defs.PillLog = enumDef("PillLog", PILL_LOG);
  defs.MedStatus = enumDef("MedStatus", MED_STATUS);
  defs.ExcludeReason = enumDef("ExcludeReason", EXCLUDE_REASON);
  defs.TemperatureUnit = enumDef("TemperatureUnit", Object.keys(BBT_RANGE));
  if (JSON.stringify(Object.keys(SKIN_TEMP_RANGE.deviation)) !== JSON.stringify(Object.keys(BBT_RANGE))) fail("skin temperature and BBT units differ");
  defs.SkinTempKind = enumDef("SkinTempKind", SKIN_TEMP_KIND);
  defs.IntervalKind = enumDef("IntervalKind", INTERVAL_KIND, (k) => INTERVAL_CODE[k as keyof typeof INTERVAL_CODE].value);
  defs.ProcedureKind = enumDef("ProcedureKind", PROCEDURE, (k) => PROCEDURE_CODE[k as keyof typeof PROCEDURE_CODE]);
  defs.ConditionStatus = enumDef("ConditionStatus", CONDITION_STATUS);
  defs.CoverageStatus = enumDef("CoverageStatus", COVERAGE_STATUS);
  defs.CoverageSeries = enumDef("CoverageSeries", COVERAGE_SERIES);
  defs.Question = enumDef("Question", QUESTION_NAMES, (q) => QUESTIONS[q as keyof typeof QUESTIONS].code);
  const answerAlias: Record<string, string> = {};
  for (const m of decl("Question").members!) {
    const q = m.value as keyof typeof QUESTIONS;
    const range = (QUESTIONS[q] as any).range as [number, number] | undefined;
    if (isCodedQuestion(q)) {
      const alias = /`(\w+)`/.exec(m.doc.text)?.[1] ?? fail(`Question "${q}" names no answer type`);
      answerAlias[q] = alias;
      if (!defs[alias]) defs[alias] = enumDef(alias, answerNames(q), (a) => answerKey(q, a));
      else enumDef(alias, answerNames(q), (a) => answerKey(q, a));
    } else if (`${tag(m.doc, "minimum")[0]}..${tag(m.doc, "maximum")[0]}` !== `${range![0]}..${range![1]}`) fail(`Question "${q}" range differs from QUESTIONS`);
  }
  defs.BuiltinSymptom = tableDef("BuiltinSymptom", BUILTIN_SYMPTOMS);
  defs.BuiltinMedication = tableDef("BuiltinMedication", BUILTIN_MEDICATIONS);
  defs.BuiltinCondition = tableDef("BuiltinCondition", BUILTIN_CONDITIONS);

  // --- reserved codes
  defs.ReservedSeriesCode = {
    title: "Built-in series code", description: "The Observation codes of the built-in series and screening questions. A custom series may not use them: put the values in the built-in instead (its coded values accept any concept).",
    enum: longForms(RESERVED_SERIES_CODES),
  };
  defs.R4VitalSignCode = {
    title: "R4 vital-sign code", description: "LOINC codes for which the HL7 validator applies an R4 vital-signs profile (requiring category vital-signs). Custom intervals may not use them; a custom series with one is a vital sign, written with category vital-signs.",
    enum: [...R4_VITAL_SIGN_CODES].sort(),
  };
  const intervalOk = new Set([OBS.contraception, OBS.pregnancy, OBS.lactation].map((o) => conceptKey(o.system, o.code)));
  defs.IntervalReservedCode = {
    title: "Per-day series code", description: "Built-in per-day series codes, which an interval may not use (the contraception, pregnancy and breastfeeding codes are allowed).",
    enum: longForms([...RESERVED_SERIES_CODES].filter((c) => !intervalOk.has(c))),
  };
  const customCode: S = { allOf: [ref("ConceptKey"), { not: ref("ReservedSeriesCode") }] };

  // --- objects
  defs.PatientInfo = obj("PatientInfo", {
    family: text(LIMITS.patientNameMaxChars),
    given: { type: "array", maxItems: LIMITS.patientGivenMax, items: text(LIMITS.patientNameMaxChars) },
    birthDate: ref("HistoryDate"),
  }, defs);
  defs.Source = obj("Source", { name: text(SOURCE_NAME_MAX), version: text(SOURCE_VERSION_MAX) }, defs);
  defs.ConditionEntry = obj("ConditionEntry", {
    code: { anyOf: [ref("BuiltinCondition"), ref("ConceptKey")] }, status: ref("ConditionStatus"), onset: ref("HistoryDate"),
  }, defs);
  defs.Coverage = obj("Coverage", {
    series: { anyOf: [ref("CoverageSeries"), ref("ConceptKey")] }, start: ref("DayIndex"), end: ref("DayIndex"), status: ref("CoverageStatus"),
  }, defs);
  const units = Object.keys(BBT_RANGE) as (keyof typeof BBT_RANGE)[];
  defs.TempEntry = obj("TempEntry", {
    value: { type: "integer" },
    time: ref("TimeOfDay"),
    excluded: { type: "boolean" },
    excludeReason: { anyOf: [ref("ExcludeReason"), ref("ConceptKey")] },
  }, defs);
  const tempEntries = (item: S): S => ({
    type: "array", description: "The day's temperature entries (see TempEntry).",
    items: { allOf: [ref("TempEntry"), { properties: { value: item } }] },
  });
  const perDayTemp = (item: S): S => ({ type: "array", maxItems: MAX_DAYS, items: { anyOf: [item, NULL_DAY, tempEntries(item)] } });
  defs.Bbt = obj("Bbt", {
    unit: ref("TemperatureUnit"),
    values: perDayTemp({ type: "integer" }),
  }, defs, {
    oneOf: units.map((u) => ({ title: `readings in ${u}`, properties: { unit: { const: u }, values: { items: { anyOf: [int(...BBT_RANGE[u]), { type: "null" }, tempEntries(int(...BBT_RANGE[u]))] } } } })),
  });
  defs.SkinTemp = obj("SkinTemp", { kind: ref("SkinTempKind"), unit: ref("TemperatureUnit"), values: perDayTemp({ type: "integer" }) }, defs, {
    oneOf: SKIN_TEMP_KIND.flatMap((k) => units.map((u) => ({ title: `${k} in ${u}`, properties: { kind: { const: k }, unit: { const: u }, values: { items: { anyOf: [int(...SKIN_TEMP_RANGE[k][u]), { type: "null" }, tempEntries(int(...SKIN_TEMP_RANGE[k][u]))] } } } }))),
  });
  defs.MedDose = obj("MedDose", {
    value: int(1, LIMITS.quantityMaxAbs),
    scale: int(0, LIMITS.quantityMaxScale),
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
  }, defs);
  defs.MedEntry = obj("MedEntry", { code: { anyOf: [ref("BuiltinMedication"), ref("ConceptKey")] }, status: ref("MedStatus"), dose: ref("MedDose") }, defs);
  defs.BuiltinInterval = obj("BuiltinInterval", { kind: ref("IntervalKind"), start: ref("DayIndex"), end: ref("DayIndex") }, defs);
  defs.CodedInterval = obj("CodedInterval", {
    code: { allOf: [ref("ConceptKey"), { not: ref("IntervalReservedCode") }, { not: ref("R4VitalSignCode") }] }, value: ref("ConceptKey"), start: ref("DayIndex"), end: ref("DayIndex"),
  }, defs);
  defs.BuiltinProcedure = obj("BuiltinProcedure", { kind: ref("ProcedureKind"), date: ref("HistoryDate"), time: ref("TimeOfDay") }, defs);
  defs.CodedProcedure = obj("CodedProcedure", { code: ref("ConceptKey"), date: ref("HistoryDate"), time: ref("TimeOfDay") }, defs);
  defs.Answer = obj("Answer", { question: ref("Question"), day: ref("DayIndex"), value: { type: ["string", "integer"] }, time: ref("TimeOfDay") }, defs, {
    oneOf: QUESTION_NAMES.map((q) => {
      const range = (QUESTIONS[q] as any).range as [number, number] | undefined;
      return { title: q, properties: { question: { const: q }, value: isCodedQuestion(q) ? { anyOf: [ref(answerAlias[q]), ref("ConceptKey")] } : int(range![0], range![1]) } };
    }),
  });
  defs.CustomBooleanSeries = obj("CustomBooleanSeries", { code: customCode, shape: { const: "boolean" }, values: perDay({ type: "boolean" }) }, defs);
  defs.CustomCodedSeries = obj("CustomCodedSeries", { code: customCode, shape: { const: "coded" }, values: perDaySet(ref("ConceptKey")) }, defs);
  defs.CustomQuantitySeries = obj("CustomQuantitySeries", {
    code: customCode, shape: { const: "quantity" },
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
    scale: int(0, LIMITS.quantityMaxScale),
    values: perDay(int(-LIMITS.quantityMaxAbs, LIMITS.quantityMaxAbs)),
  }, defs);
  defs.CustomBooleanComponent = obj("CustomBooleanComponent", { code: ref("ConceptKey"), shape: { const: "boolean" } }, defs);
  defs.CustomCodedComponent = obj("CustomCodedComponent", { code: ref("ConceptKey"), shape: { const: "coded" } }, defs);
  defs.CustomQuantityComponent = obj("CustomQuantityComponent", {
    code: ref("ConceptKey"), shape: { const: "quantity" },
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
    scale: int(0, LIMITS.quantityMaxScale),
  }, defs);
  defs.CustomComponentsSeries = obj("CustomComponentsSeries", {
    code: customCode, shape: { const: "components" },
    components: { type: "array", maxItems: LIMITS.maxComponents, items: { oneOf: [ref("CustomBooleanComponent"), ref("CustomCodedComponent"), ref("CustomQuantityComponent")] } },
    values: perDay({ type: "array", maxItems: LIMITS.maxComponents, items: { anyOf: [{ type: "boolean" }, ref("ConceptKey"), int(-LIMITS.quantityMaxAbs, LIMITS.quantityMaxAbs), { type: "null" }] } }),
  }, defs);

  // --- labels: keys outside the well-known systems and not built-in
  const builtinOther = [...BUILTIN_CONCEPTS].filter((k) => !/^\d+$/.test(k) && !WELL_KNOWN_SYSTEMS.some((s) => k.startsWith(s + "|"))).sort();
  const labelKey: S = {
    allOf: [ref("ConceptKey"),
      { not: { pattern: `^([0-9]+|(${sysAlts})\\|.*)$` }, description: "Not SNOMED CT or another well-known system (their displays are looked up)." },
      { not: { enum: builtinOther }, description: "Not a built-in concept." }],
  };

  // --- the model
  if (!/^\d{4}-01-01$/.test(MIN_START) || !/^\d{4}-12-31$/.test(MAX_START) || MIN_START.slice(0, 2) !== "20" || MAX_START.slice(0, 4) !== "2099" || MIN_START.slice(0, 4) !== "2000") fail("MIN_START/MAX_START changed; update the start pattern");
  const root = obj("CycleYear", {
    patient: ref("PatientInfo"),
    source: ref("Source"),
    reduced: { type: "boolean" },
    start: { type: "string", pattern: `^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$` },
    days: int(1, MAX_DAYS),
    conditions: { type: "array", items: ref("ConditionEntry") },
    coverage: { type: "array", items: ref("Coverage") },
    bleeding: perDay(ref("Bleeding")),
    volume: perDay(int(0, VOLUME_MAX_ML)),
    pain: perDay(int(0, 10)),
    symptoms: perDaySet({ anyOf: [ref("BuiltinSymptom"), ref("ConceptKey")] }),
    bbt: ref("Bbt"),
    skinTemp: ref("SkinTemp"),
    mucus: coded("Mucus"),
    ovulationTest: coded("OvulationTest"),
    progesteroneTest: coded("TestResult"),
    pregnancyTest: coded("TestResult"),
    sex: coded("Sex"),
    mood: coded("Mood"),
    energy: coded("Energy"),
    sleep: perDay(int(0, SLEEP_MAX_MIN)),
    pill: perDay(ref("PillLog")),
    medications: perDaySet(ref("MedEntry")),
    intervals: { type: "array", maxItems: LIMITS.maxIntervals, items: { oneOf: [ref("BuiltinInterval"), ref("CodedInterval")] } },
    procedures: { type: "array", maxItems: LIMITS.maxProcedures, items: { oneOf: [ref("BuiltinProcedure"), ref("CodedProcedure")] } },
    answers: { type: "array", items: ref("Answer") },
    custom: { type: "array", maxItems: LIMITS.maxCustomSeries, items: { oneOf: [ref("CustomBooleanSeries"), ref("CustomCodedSeries"), ref("CustomQuantitySeries"), ref("CustomComponentsSeries")] } },
    labels: { type: "object", maxProperties: LIMITS.maxLabels, propertyNames: labelKey, additionalProperties: text(LIMITS.labelMaxChars) },
  }, defs);

  const description = [
    `The input of the cycle-year codec: one tracking window of consumer menstrual-cycle tracking, as JSON. Derived from the TypeScript types in model.d.ts (${TYPES_URL}), which are the normative definition; where this schema and the types or validate() in model.ts differ, the types and validate() win.`,
    "This schema is necessary, not sufficient. A model that validate() accepts always satisfies it, but these cross-field rules are checked only by validate() / validateJson() and the codec's encoder:",
    ...CROSS_FIELD_RULES.map((r) => `- ${r.id}: ${r.rule}`),
    "Order inside arrays of statements and per-day sets is free, and non-canonical spellings (http://snomed.info/sct|<id>, a concept equal to a built-in value) are accepted: the encoder normalizes.",
    "Patterns are ECMA-262 regular expressions with Unicode (u flag) semantics.",
  ].join("\n");
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: SCHEMA_ID,
    ...root,
    title: "cycle-year model",
    description,
    $defs: Object.fromEntries(Object.keys(defs).sort().map((k) => [k, defs[k]])),
  };
}

/* ------------------------------------------------------------------ */
/* Markdown generated from the schema                                   */
/* ------------------------------------------------------------------ */

const defName = (r: string) => r.split("/").pop()!;
/** A short type summary of a schema, for the reference tables. */
function typeStr(s: S, defs: S): string {
  const alts = (parts: string[]) => {
    const rest = parts.filter((p) => p !== "null");
    return rest.length < parts.length && rest.length ? `${rest.join(" \\| ")}, or null` : parts.join(" \\| ");
  };
  const inner = (x: S) => { const t = typeStr(x, defs); return / \\\| |, or null/.test(t) ? `(${t})` : t; };
  if (s.$ref) { const n = defName(s.$ref); return n === "ConceptKey" ? "[concept](#4-concepts-and-escapes)" : defs[n]?.oneOf?.every((x: S) => "const" in x) || defs[n]?.type === "object" ? `[${n}](#${n.toLowerCase()})` : n; }
  if ("const" in s) return `\`${JSON.stringify(s.const)}\``;
  if (s.allOf) return typeStr(s.allOf[0], defs) + " (restricted)";
  const branches = s.anyOf ?? (s.oneOf?.every((x: S) => !("const" in x)) ? s.oneOf : null);
  if (branches) return alts(branches.map((x: S) => typeStr(x, defs)));
  const ts: string[] = Array.isArray(s.type) ? s.type : [s.type];
  return alts(ts.map((t) => {
    if (t === "null") return "null";
    if (t === "array") return `array${s.maxItems != null ? ` (≤ ${s.maxItems})` : ""} of ${inner(s.items ?? {})}`;
    if (t === "integer") return s.minimum != null ? `integer ${s.minimum}..${s.maximum}` : "integer";
    if (t === "string") return s.maxLength ? `string (1–${s.maxLength} chars)` : s.pattern ? "string (pattern)" : "string";
    if (t === "object") return s.propertyNames ? `object {concept: string (1–${s.additionalProperties.maxLength} chars)}${s.maxProperties ? `, ≤ ${s.maxProperties} keys` : ""}` : "object";
    return t ?? "any";
  }));
}
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function referenceMd(schema: S): string {
  const defs = schema.$defs;
  const out: string[] = [];
  const table = (o: S, prefix: string) => {
    out.push("| field | required | type | meaning |", "|---|---|---|---|");
    for (const [k, p] of Object.entries<S>(o.properties)) out.push(`| \`${prefix}${k}\` | ${o.required.includes(k) ? "yes" : ""} | ${typeStr(stripAnn(p), defs)} | ${cell(p.description ?? "")} |`);
  };
  out.push("### Shared shapes", "", "| name | type | meaning |", "|---|---|---|");
  for (const n of ["ConceptKey", "DayIndex", "HistoryDate"]) out.push(`| \`${n}\` | ${n === "ConceptKey" ? "string (SNOMED CT id or system\\|code)" : typeStr(stripAnn(defs[n]), defs)} | ${cell(defs[n].description)} |`);
  out.push("", "### The model object", "", cell(schema.properties ? decl("CycleYear").doc.text : ""), "");
  table(schema, "");
  const objects = Object.keys(defs).filter((n) => defs[n].type === "object" && defs[n].properties);
  for (const n of objects) {
    out.push("", `### ${n}`, "", cell(defs[n].description), "");
    table(defs[n], "");
    for (const part of [...(defs[n].allOf ?? []), ...(defs[n].oneOf ? [{ description: "Exactly one of:", oneOf: defs[n].oneOf }] : [])])
      if (part.oneOf) out.push("", `${part.description ?? "Exactly one of:"} ${part.oneOf.map((b: S) => `${b.title}${b.properties?.values?.items?.anyOf?.[0]?.minimum != null ? ` (${b.properties.values.items.anyOf[0].minimum}..${b.properties.values.items.anyOf[0].maximum})` : ""}${b.properties?.value ? ` → ${typeStr(b.properties.value, defs)}` : ""}`).join("; ")}.`);
      else if (part.description) out.push("", part.description);
  }
  return out.join("\n");
}
const stripAnn = (p: S): S => { const { title, description, examples, ...rest } = p; return rest; };

export function enumerationsMd(schema: S): string {
  const defs = schema.$defs;
  const out: string[] = [];
  for (const n of Object.keys(defs).filter((k) => defs[k].oneOf?.every((x: S) => "const" in x))) {
    out.push(`### ${n}`, "", cell(defs[n].description), "", "| value | meaning |", "|---|---|");
    for (const v of defs[n].oneOf) out.push(`| \`${v.const}\` | ${cell(v.description)}${v.$comment ? ` (${v.$comment.replace(/^concept /, "")})` : ""} |`);
    out.push("");
  }
  return out.join("\n").trimEnd();
}

export function rulesMd(): string {
  return ["| rule | what to do |", "|---|---|", ...CROSS_FIELD_RULES.map((r) => `| \`${r.id}\` | ${cell(r.rule)} |`)].join("\n");
}

/* ------------------------------------------------------------------ */
/* Examples and output                                                  */
/* ------------------------------------------------------------------ */

/** JSON with objects indented and arrays of scalars (or of arrays of scalars) on one line. */
export function pretty(v: unknown, ind = ""): string {
  const scalar = (x: unknown) => x === null || typeof x !== "object";
  if (scalar(v)) return JSON.stringify(v);
  if (Array.isArray(v)) {
    if (v.every((x) => scalar(x) || (Array.isArray(x) && x.every(scalar)))) return JSON.stringify(v).replace(/,/g, ", ");
    return `[\n${v.map((x) => ind + "  " + pretty(x, ind + "  ")).join(",\n")}\n${ind}]`;
  }
  const e = Object.entries(v as object);
  if (!e.length) return "{}";
  return `{\n${e.map(([k, x]) => `${ind}  ${JSON.stringify(k)}: ${pretty(x, ind + "  ")}`).join(",\n")}\n${ind}}`;
}

export async function examples(): Promise<Record<string, string>> {
  const { SAMPLES } = await import("./sample.ts");
  return Object.fromEntries(SAMPLES.map((s) => [`${s.name}.model.json`, pretty(normalize(s.model as CycleYear)) + "\n"]));
}

/** Replaces the text between `<!-- generated:NAME -->` and `<!-- /generated:NAME -->`. */
export function splice(md: string, name: string, body: string): string {
  const a = `<!-- generated:${name} (bun make-schema.ts --write) -->`, b = `<!-- /generated:${name} -->`;
  const i = md.indexOf(a), j = md.indexOf(b);
  if (i < 0 || j < 0) throw new Error(`MODEL.md has no ${a} … ${b} section`);
  return md.slice(0, i + a.length) + "\n\n" + body + "\n\n" + md.slice(j);
}

export async function outputs(): Promise<Record<string, string>> {
  const schema = buildSchema();
  const files: Record<string, string> = { "model.schema.json": JSON.stringify(schema, null, 2) + "\n" };
  for (const [name, text] of Object.entries(await examples())) files[`examples/${name}`] = text;
  let md = await Bun.file(`${DIR}/MODEL.md`).text();
  md = splice(md, "reference", referenceMd(schema));
  md = splice(md, "enumerations", enumerationsMd(schema));
  md = splice(md, "rules", rulesMd());
  files["MODEL.md"] = md;
  return files;
}

if (import.meta.main) {
  const files = await outputs();
  const stale: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    const f = Bun.file(`${DIR}/${path}`);
    if (!(await f.exists()) || (await f.text()) !== text) stale.push(path);
  }
  if (Bun.argv.includes("--write")) {
    for (const p of stale) await Bun.write(`${DIR}/${p}`, files[p]);
    console.log(stale.length ? `wrote ${stale.join(", ")}` : "all current");
  } else console.log(stale.length ? `stale: ${stale.join(", ")}` : "all current");
}
