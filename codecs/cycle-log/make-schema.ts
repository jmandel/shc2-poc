/**
 * make-schema.ts — derives model.schema.json (JSON Schema 2020-12), the published
 * example models and the generated sections of MODEL.md.
 *
 * Sources, so nothing can drift:
 * - model.d.ts (the normative types): object fields, optionality,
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
  BBT_RANGE, BLEEDING, BUILTIN_CONDITIONS, BUILTIN_MEDICATIONS, BUILTIN_SYMPTOMS, CONDITION_KEY_BY_KIND, CONDITION_KIND,
  CONDITION_STATUS, ENERGY, EXCLUDE_REASON, INTERVAL_CODE, INTERVAL_KIND, LIMITS, MAX_DATE, MAX_DAYS, MAX_FACTS,
  MED_STATUS, MEDICATION_KEY_BY_KIND, MEDICATION_KIND, MIN_DATE, MOOD, MUCUS, OBS, OVULATION_TEST, PILL_LOG, PROCEDURE,
  PROCEDURE_CODE, QUESTIONS, QUESTION_NAMES, R4_VITAL_SIGN_CODES, RESERVED_SERIES_CODES, SEX, SKIN_TEMP_KIND,
  SKIN_TEMP_RANGE, SLEEP_MAX_MIN, SOURCE_NAME_MAX, SOURCE_VERSION_MAX, SYMPTOM_KEY_BY_KIND, SYMPTOM_KIND, TEST_RESULT,
  VOLUME_MAX_ML, answerKey, answerNames, conceptKey, isCodedQuestion, normalize, parseConcept, type CycleLog,
} from "./model.ts";

export const SCHEMA_ID = "https://joshuamandel.com/shc2-poc/codecs/cycle-log/model.schema.json";
export const TYPES_URL = "https://joshuamandel.com/shc2-poc/codecs/cycle-log/model.d.ts";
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
      const body = /^((?:\/\*\*(?:(?!\*\/)[\s\S])*\*\/|\{[^}]*\}|[^;])*);/.exec(rest)![1];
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
    // Optional fields accept null gracefully on input (omitted canonically by normalize)
    if (f.optional || /\|\s*null$/.test(f.type)) s = withNull(s);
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

/** A built-in keyword enum backed by a vocab table: members match `kinds` in order, `@code` matches `keyByKind`, and each description starts with `table[i].label`. */
function tableKindDef(alias: string, kinds: readonly string[], keyByKind: Record<string, string>, table: readonly { id: string; label: string }[]): S {
  const s = enumDef(alias, kinds, (k) => keyByKind[k]);
  table.forEach((e, i) => {
    if (!s.oneOf[i].description.startsWith(e.label)) fail(`${alias} "${kinds[i]}" says "${s.oneOf[i].description}", vocab.ts says "${e.label}"`);
  });
  return s;
}

/** Build a schema matching any CodeableConcept whose coding[0] has (system, code) in `keys`. */
function codeableConceptSetSchema(keys: Iterable<string>): S {
  const bySys = new Map<string, string[]>();
  for (const k of keys) {
    const { system, code } = parseConcept(k);
    (bySys.get(system) ?? bySys.set(system, []).get(system)!).push(code);
  }
  const branches = [...bySys.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([system, codes]) => ({
      properties: {
        coding: {
          type: "array",
          minItems: 1,
          items: {
            properties: { system: { const: system }, code: { enum: [...new Set(codes)].sort() } },
            required: ["system", "code"],
          },
        },
      },
      required: ["coding"],
    }));
  return branches.length === 1 ? branches[0] : { anyOf: branches };
}

/* ------------------------------------------------------------------ */
/* The cross-field rules                                                */
/* ------------------------------------------------------------------ */

/** What validate() checks that a JSON Schema cannot express. Each is one sentence a developer can act on. */
export const CROSS_FIELD_RULES: { id: string; rule: string }[] = [
  { id: "date-span", rule: `Across all daily series, intervals and answers, recorded dates span at most ${MAX_DAYS.toLocaleString("en-US")} days from earliest to latest, and every interval has \`start\` ≤ \`end\`.` },
  { id: "calendar-date", rule: "Every full calendar date (`DateTime`, `CalendarDate`, `FhirInstant`, and full dates in `FhirDate` / `FhirDateTime`) is a real Gregorian date (no 2026-02-30; 29 February only in leap years)." },
  { id: "decimal-precision", rule: `Temperature readings (\`bbt\`, \`skinTemp\`) have at most 2 decimal places; medication doses and custom quantities have at most ${LIMITS.quantityMaxScale} decimal places.` },
  { id: "snomed-check-digit", rule: "A SNOMED CT `Coding` (`system: \"http://snomed.info/sct\"`) has a 6-18 digit concept id passing the Verhoeff check digit with partition 00 or 10 (not a description or relationship id)." },
  { id: "no-unpaired-surrogates", rule: "Codes, displays, texts and names contain no unpaired UTF-16 surrogate (possible only through a `\\ud800`-style escape in JSON text)." },
  { id: "display-consistency", rule: `For non-built-in coded concepts, every occurrence of the same \`(system, code)\` with a \`display\` must agree on the same display, and every occurrence with \`text\` must agree on the same text; \`text\` is not allowed on built-in concepts; at most ${LIMITS.maxLabels} distinct escape labels (displays, coded texts, and text-only concepts) may appear on a card.` },
  { id: "unique-custom-code", rule: "Each custom series has a different `code` (distinct `(system, code)` or distinct text-only `text`)." },
  { id: "entries", rule: "A temperature entry's `excludeReason` is allowed only when `excluded` is true (identical entries, and entries that disagree, are all valid: each is its own fact)." },
  { id: "component-reading", rule: `A components series declares 1-${LIMITS.maxComponents} components with distinct codes; each entry records at least one component with no duplicate code, matching a declared component and carrying a value of that component's \`valueType\`. A component code has one \`valueType\`, and as a quantity one unit, on the whole card.` },
  { id: "vital-sign-profile", rule: "A custom series whose code has its own R4 vital-signs profile has that profile's valueType and unit: 8310-5 in Cel or [degF], 8867-4 and 9279-1 in /min, 2708-6 in %, 8302-2 and 9843-4 in cm or [in_i], 29463-7 in kg, g or [lb_av], 39156-5 in kg/m2 (quantity series), and 85354-9 a components series whose 8480-6 and 8462-4 components are quantities in mm[Hg]; in any R4 vital-sign series a quantity component's unit is one of %, cm, [in_i], kg, g, [lb_av], Cel, [degF], mm[Hg], /min, kg/m2, m2." },
  { id: "fact-limit", rule: `The model has at most ${MAX_FACTS.toLocaleString("en-US")} facts in all (a bound on encoder and decoder work, far above real use).` },
  { id: "number-spelling", rule: "In JSON text, integer fields (`pain`, `volume`, `sleep`, numeric `answers`) are spelled `-?(0|[1-9][0-9]*)`; decimal fields are spelled `-?(0|[1-9][0-9]*)(\\.[0-9]{1,N})?` (N = 2 for temperatures, N = 6 for doses and custom quantities); never `-0`, `-0.0` or scientific notation." },
];

/* ------------------------------------------------------------------ */
/* The schema                                                           */
/* ------------------------------------------------------------------ */

export function buildSchema(typesSrc?: string): S {
  TYPES = readTypes(typesSrc ?? require("node:fs").readFileSync(TYPES_PATH, "utf8"));
  const defs: S = {};

  // --- shared shapes
  const codeChar = "[^\\s\\x00-\\x1f\\x7f]";
  const text = (max: number): S => ({ type: "string", minLength: 1, maxLength: max, pattern: "^[^\\s\\x00-\\x1f\\x7f](?:[^\\x00-\\x1f\\x7f]*[^\\s\\x00-\\x1f\\x7f])?$" });
  defs.Coding = obj("Coding", {
    system: { type: "string", minLength: 1, maxLength: LIMITS.systemMaxChars, pattern: "^[A-Za-z][A-Za-z0-9+.-]*:[\\x21-\\x7b\\x7d\\x7e]+$" },
    code: { type: "string", minLength: 1, maxLength: LIMITS.codeMaxChars, pattern: `^${codeChar}+(?: ${codeChar}+)*$` },
    display: text(LIMITS.labelMaxChars),
  }, defs);
  defs.CodeableConcept = {
    ...annotate(decl("CodeableConcept").doc),
    type: "object",
    additionalProperties: false,
    properties: {
      coding: {
        title: "Single-element Coding array",
        description: "At most one standard FHIR Coding `{ system, code, display? }`. Required unless `text` is given.",
        ...withNull({ type: "array", minItems: 1, maxItems: 1, items: ref("Coding") }),
      },
      text: {
        title: "Plain-text representation",
        description: `Plain-text label (1-${LIMITS.labelMaxChars} characters, no control characters or leading/trailing whitespace). Required when \`coding\` is absent; optional on non-built-in escape codings; not allowed on built-in concepts.`,
        ...withNull(text(LIMITS.labelMaxChars)),
      },
    },
    anyOf: [
      { required: ["coding"], properties: { coding: { type: "array", minItems: 1, maxItems: 1, items: ref("Coding") } } },
      { required: ["text"], properties: { text: text(LIMITS.labelMaxChars) } },
    ],
  };

  if (MIN_DATE !== "2000-01-01" || MAX_DATE !== "2099-12-31") fail("MIN_DATE/MAX_DATE changed; update CalendarDate pattern");
  const CAL_DATE = "20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])";
  const HIST_YEAR = "(19[0-9]{2}|20[0-9]{2}|21[0-4][0-9]|2150)";
  const TIME_TZ = "([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9])?(Z|(?!-00:00$)[+-](0[0-9]|1[0-4]):(00|15|30|45))";
  defs.CalendarDate = { ...annotate(decl("CalendarDate").doc), type: "string", pattern: `^${CAL_DATE}$` };
  defs.DateTime = { ...annotate(decl("DateTime").doc), type: "string", pattern: `^${CAL_DATE}(T${TIME_TZ})?$` };
  defs.FhirDate = { ...annotate(decl("FhirDate").doc), type: "string", pattern: `^${HIST_YEAR}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?$` };
  defs.FhirDateTime = { ...annotate(decl("FhirDateTime").doc), type: "string", pattern: `^${HIST_YEAR}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01])(T${TIME_TZ})?)?)?$` };
  defs.FhirInstant = { ...annotate(decl("FhirInstant").doc), type: "string", pattern: `^${CAL_DATE}T${TIME_TZ}$` };

  const obsDecl = decl("ObservationEntry");
  const obsFieldDoc = (n: string) => annotate(obsDecl.fields!.find((f) => f.name === n)!.doc);
  const obsSeries = (item: S): S => ({
    type: "array",
    items: {
      title: "ObservationEntry",
      description: obsDecl.doc.text,
      type: "object",
      required: ["date", "value"],
      additionalProperties: false,
      properties: {
        date: { ...obsFieldDoc("date"), ...ref("DateTime") },
        value: { ...obsFieldDoc("value"), ...item },
      },
    },
  });
  const int = (min: number, max: number): S => ({ type: "integer", minimum: min, maximum: max });
  const numRange = (min: number, max: number): S => ({ type: "number", minimum: min, maximum: max });
  const codedSeries = (alias: string): S => obsSeries({ anyOf: [ref(alias), ref("CodeableConcept")] });
  const MAX_QTY = 999_999_999.999999;
  const MIN_POS_QTY = 0.000001;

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
  defs.SymptomKind = tableKindDef("SymptomKind", SYMPTOM_KIND, SYMPTOM_KEY_BY_KIND, BUILTIN_SYMPTOMS);
  defs.MedicationKind = tableKindDef("MedicationKind", MEDICATION_KIND, MEDICATION_KEY_BY_KIND, BUILTIN_MEDICATIONS);
  defs.ConditionKind = tableKindDef("ConditionKind", CONDITION_KIND, CONDITION_KEY_BY_KIND, BUILTIN_CONDITIONS);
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

  // --- reserved codes (matching CodeableConcept objects by coding[0] system + code)
  defs.ReservedSeriesCode = {
    title: "Built-in series code",
    description: "The Observation codes of the built-in series and screening questions. A custom series may not use them: put the values in the built-in instead (its coded values accept any CodeableConcept).",
    ...codeableConceptSetSchema(RESERVED_SERIES_CODES),
  };
  defs.R4VitalSignCode = {
    title: "R4 vital-sign code",
    description: "LOINC codes for which the HL7 validator applies an R4 vital-signs profile (requiring category vital-signs). Custom intervals may not use them; a custom series with one is a vital sign, written with category vital-signs.",
    ...codeableConceptSetSchema(R4_VITAL_SIGN_CODES),
  };
  const intervalOk = new Set([OBS.contraception, OBS.pregnancy, OBS.lactation].map((o) => conceptKey(o.system, o.code)));
  defs.IntervalReservedCode = {
    title: "Per-day series code",
    description: "Built-in per-day series codes, which an interval may not use (the contraception, pregnancy and breastfeeding codes are allowed).",
    ...codeableConceptSetSchema([...RESERVED_SERIES_CODES].filter((c) => !intervalOk.has(c))),
  };
  const customCode: S = { allOf: [ref("CodeableConcept"), { not: ref("ReservedSeriesCode") }] };

  // --- objects
  defs.PatientInfo = obj("PatientInfo", {
    family: text(LIMITS.patientNameMaxChars),
    given: { type: "array", maxItems: LIMITS.patientGivenMax, items: text(LIMITS.patientNameMaxChars) },
    birthDate: ref("FhirDate"),
  }, defs);
  defs.Source = obj("Source", { name: text(SOURCE_NAME_MAX), version: text(SOURCE_VERSION_MAX) }, defs);
  defs.ConditionEntry = obj("ConditionEntry", {
    code: { anyOf: [ref("ConditionKind"), ref("CodeableConcept")] }, status: ref("ConditionStatus"), onset: ref("FhirDate"),
  }, defs);
  const units = Object.keys(BBT_RANGE) as (keyof typeof BBT_RANGE)[];
  defs.TempEntry = obj("TempEntry", {
    date: ref("DateTime"),
    value: { type: "number" },
    excluded: { type: "boolean" },
    excludeReason: { anyOf: [ref("ExcludeReason"), ref("CodeableConcept")] },
  }, defs);
  defs.Bbt = obj("Bbt", {
    unit: ref("TemperatureUnit"),
    entries: { type: "array", items: ref("TempEntry") },
  }, defs, {
    oneOf: units.map((u) => ({
      title: `readings in ${u}`,
      properties: { unit: { const: u }, entries: { items: { properties: { value: numRange(...BBT_RANGE[u]) } } } },
    })),
  });
  defs.SkinTemp = obj("SkinTemp", {
    kind: ref("SkinTempKind"),
    unit: ref("TemperatureUnit"),
    entries: { type: "array", items: ref("TempEntry") },
  }, defs, {
    oneOf: SKIN_TEMP_KIND.flatMap((k) => units.map((u) => ({
      title: `${k} in ${u}`,
      properties: { kind: { const: k }, unit: { const: u }, entries: { items: { properties: { value: numRange(...SKIN_TEMP_RANGE[k][u]) } } } },
    }))),
  });
  defs.MedDose = obj("MedDose", {
    value: numRange(MIN_POS_QTY, MAX_QTY),
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
  }, defs);
  defs.MedEntry = obj("MedEntry", {
    date: ref("DateTime"), code: { anyOf: [ref("MedicationKind"), ref("CodeableConcept")] }, status: ref("MedStatus"), dose: ref("MedDose"),
  }, defs);
  defs.BuiltinInterval = obj("BuiltinInterval", { kind: ref("IntervalKind"), start: ref("CalendarDate"), end: ref("CalendarDate") }, defs);
  defs.CodedInterval = obj("CodedInterval", {
    code: { allOf: [ref("CodeableConcept"), { not: ref("IntervalReservedCode") }, { not: ref("R4VitalSignCode") }] },
    value: ref("CodeableConcept"),
    start: ref("CalendarDate"),
    end: ref("CalendarDate"),
  }, defs);
  defs.Procedure = obj("Procedure", {
    date: ref("FhirDateTime"),
    code: { anyOf: [ref("ProcedureKind"), ref("CodeableConcept")] },
  }, defs);
  defs.Answer = obj("Answer", {
    date: ref("DateTime"),
    question: ref("Question"),
    value: { anyOf: [{ type: "string" }, { type: "integer" }, ref("CodeableConcept")] },
  }, defs, {
    oneOf: QUESTION_NAMES.map((q) => {
      const range = (QUESTIONS[q] as any).range as [number, number] | undefined;
      return {
        title: q,
        properties: {
          question: { const: q },
          value: isCodedQuestion(q) ? { anyOf: [ref(answerAlias[q]), ref("CodeableConcept")] } : int(range![0], range![1]),
        },
      };
    }),
  });
  defs.CustomBooleanSeries = obj("CustomBooleanSeries", { code: customCode, valueType: { const: "boolean" }, entries: obsSeries({ type: "boolean" }) }, defs);
  defs.CustomCodedSeries = obj("CustomCodedSeries", { code: customCode, valueType: { const: "coded" }, entries: obsSeries(ref("CodeableConcept")) }, defs);
  defs.CustomQuantitySeries = obj("CustomQuantitySeries", {
    code: customCode, valueType: { const: "quantity" },
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
    entries: obsSeries(numRange(-MAX_QTY, MAX_QTY)),
  }, defs);
  defs.CustomBooleanComponent = obj("CustomBooleanComponent", { code: ref("CodeableConcept"), valueType: { const: "boolean" } }, defs);
  defs.CustomCodedComponent = obj("CustomCodedComponent", { code: ref("CodeableConcept"), valueType: { const: "coded" } }, defs);
  defs.CustomQuantityComponent = obj("CustomQuantityComponent", {
    code: ref("CodeableConcept"), valueType: { const: "quantity" },
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
  }, defs);
  defs.CustomComponentValue = obj("CustomComponentValue", {
    code: ref("CodeableConcept"),
    value: { anyOf: [{ type: "boolean" }, ref("CodeableConcept"), numRange(-MAX_QTY, MAX_QTY)] },
  }, defs);
  defs.CustomComponentsEntry = obj("CustomComponentsEntry", {
    date: ref("DateTime"),
    components: { type: "array", maxItems: LIMITS.maxComponents, items: ref("CustomComponentValue") },
  }, defs);
  defs.CustomComponentsSeries = obj("CustomComponentsSeries", {
    code: customCode, valueType: { const: "components" },
    components: { type: "array", maxItems: LIMITS.maxComponents, items: { oneOf: [ref("CustomBooleanComponent"), ref("CustomCodedComponent"), ref("CustomQuantityComponent")] } },
    entries: { type: "array", items: ref("CustomComponentsEntry") },
  }, defs);

  // --- the model
  const root = obj("CycleLog", {
    patient: ref("PatientInfo"),
    source: ref("Source"),
    exportedAt: ref("FhirInstant"),
    reduced: { type: "boolean" },
    conditions: { type: "array", items: ref("ConditionEntry") },
    bleeding: obsSeries(ref("Bleeding")),
    volume: obsSeries(int(0, VOLUME_MAX_ML)),
    pain: obsSeries(int(0, 10)),
    symptoms: codedSeries("SymptomKind"),
    bbt: ref("Bbt"),
    skinTemp: ref("SkinTemp"),
    mucus: codedSeries("Mucus"),
    ovulationTest: codedSeries("OvulationTest"),
    progesteroneTest: codedSeries("TestResult"),
    pregnancyTest: codedSeries("TestResult"),
    sex: codedSeries("Sex"),
    mood: codedSeries("Mood"),
    energy: codedSeries("Energy"),
    sleep: obsSeries(int(0, SLEEP_MAX_MIN)),
    pill: obsSeries(ref("PillLog")),
    medications: { type: "array", items: ref("MedEntry") },
    intervals: { type: "array", maxItems: LIMITS.maxIntervals, items: { oneOf: [ref("BuiltinInterval"), ref("CodedInterval")] } },
    procedures: { type: "array", maxItems: LIMITS.maxProcedures, items: ref("Procedure") },
    answers: { type: "array", items: ref("Answer") },
    custom: { type: "array", maxItems: LIMITS.maxCustomSeries, items: { oneOf: [ref("CustomBooleanSeries"), ref("CustomCodedSeries"), ref("CustomQuantitySeries"), ref("CustomComponentsSeries")] } },
  }, defs);

  const description = [
    `The input of the cycle-log codec: consumer menstrual-cycle tracking as uniform dated arrays with readable built-in keywords, FHIR R4 CodeableConcept escapes, and FHIR dateTime, as JSON. Derived from the TypeScript types in model.d.ts (${TYPES_URL}), which are the normative definition; where this schema and the types or validate() in model.ts differ, the types and validate() win.`,
    "This schema is necessary, not sufficient. A model that validate() accepts always satisfies it, but these cross-field rules are checked only by validate() / validateJson() and the codec's encoder:",
    ...CROSS_FIELD_RULES.map((r) => `- ${r.id}: ${r.rule}`),
    "Order inside arrays is free, and non-canonical spellings (a CodeableConcept equal to a built-in keyword, Z offset, ':00' seconds, display on a built-in concept) are accepted: the encoder normalizes.",
    "Patterns are ECMA-262 regular expressions with Unicode (u flag) semantics.",
  ].join("\n");
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: SCHEMA_ID,
    ...root,
    title: "cycle-log model",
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
  if (s.$ref) { const n = defName(s.$ref); return defs[n]?.oneOf?.every((x: S) => "const" in x) || defs[n]?.type === "object" ? `[${n}](#${n.toLowerCase()})` : n; }
  if ("const" in s) return `\`${JSON.stringify(s.const)}\``;
  if (s.allOf) return typeStr(s.allOf[0], defs) + " (restricted)";
  const branches = s.anyOf ?? (s.oneOf?.every((x: S) => !("const" in x)) ? s.oneOf : null);
  if (branches) return alts(branches.map((x: S) => typeStr(x, defs)));
  const ts: string[] = Array.isArray(s.type) ? s.type : [s.type];
  return alts(ts.map((t) => {
    if (t === "null") return "null";
    if (t === "array") return `array${s.maxItems != null ? ` (≤ ${s.maxItems})` : ""} of ${inner(s.items ?? {})}`;
    if (t === "integer") return s.minimum != null ? `integer ${s.minimum}..${s.maximum}` : "integer";
    if (t === "number") return s.minimum != null ? `number ${s.minimum}..${s.maximum}` : "number";
    if (t === "string") return s.maxLength ? `string (1–${s.maxLength} chars)` : s.pattern ? "string (pattern)" : "string";
    if (t === "object") {
      if (s.properties?.date && s.properties?.value && Object.keys(s.properties).length === 2) {
        return `{date: DateTime, value: ${typeStr(stripAnn(s.properties.value), defs)}}`;
      }
      if (s.propertyNames) return `object {${typeStr(s.propertyNames, defs)}: ${typeStr(s.additionalProperties, defs)}}${s.maxProperties ? `, ≤ ${s.maxProperties} keys` : ""}`;
      return "object";
    }
    return t ?? "any";
  }));
}
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function referenceMd(schema: S): string {
  const defs = schema.$defs;
  const out: string[] = [];
  const table = (o: S, prefix: string) => {
    out.push("| field | required | type | meaning |", "|---|---|---|---|");
    for (const [k, p] of Object.entries<S>(o.properties)) out.push(`| \`${prefix}${k}\` | ${(o.required ?? []).includes(k) ? "yes" : ""} | ${typeStr(stripAnn(p), defs)} | ${cell(p.description ?? "")} |`);
  };
  out.push("### Shared shapes", "", "| name | type | meaning |", "|---|---|---|");
  for (const n of ["CalendarDate", "DateTime", "FhirDate", "FhirDateTime", "FhirInstant"])
    out.push(`| \`${n}\` | ${typeStr(stripAnn(defs[n]), defs)} | ${cell(defs[n].description)} |`);
  out.push("", "### The model object", "", cell(schema.properties ? decl("CycleLog").doc.text : ""), "");
  table(schema, "");
  const objects = Object.keys(defs).filter((n) => defs[n].type === "object" && defs[n].properties);
  for (const n of objects) {
    out.push("", `### ${n}`, "", cell(defs[n].description), "");
    table(defs[n], "");
    for (const part of [...(defs[n].allOf ?? []), ...(defs[n].oneOf ? [{ description: "Exactly one of:", oneOf: defs[n].oneOf }] : [])])
      if (part.oneOf) out.push("", `${part.description ?? "Exactly one of:"} ${part.oneOf.map((b: S) => `${b.title}${b.properties?.entries?.items?.properties?.value?.minimum != null ? ` (${b.properties.entries.items.properties.value.minimum}..${b.properties.entries.items.properties.value.maximum})` : ""}${b.properties?.value ? ` → ${typeStr(b.properties.value, defs)}` : ""}`).join("; ")}.`);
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

const inline = (x: unknown): string => {
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(inline).join(", ")}]`;
  return `{ ${Object.entries(x).map(([k, y]) => `${JSON.stringify(k)}: ${inline(y)}`).join(", ")} }`;
};
const hasNestedArray = (x: unknown): boolean => {
  if (Array.isArray(x)) return true;
  if (x && typeof x === "object") return Object.values(x).some(hasNestedArray);
  return false;
};

/** JSON with objects indented, compact one-line leaf objects (entries, codings), and scalar arrays on one line. */
export function pretty(v: unknown, ind = ""): string {
  const scalar = (x: unknown) => x === null || typeof x !== "object";
  if (scalar(v)) return JSON.stringify(v);
  if (Array.isArray(v)) {
    if (v.every((x) => scalar(x) || (Array.isArray(x) && x.every(scalar)))) return inline(v);
    return `[\n${v.map((x) => ind + "  " + pretty(x, ind + "  ")).join(",\n")}\n${ind}]`;
  }
  const e = Object.entries(v as object);
  if (!e.length) return "{}";
  if (ind.length > 0 && !hasNestedArray(v)) {
    const one = inline(v);
    if (one.length <= 140) return one;
  }
  return `{\n${e.map(([k, x]) => `${ind}  ${JSON.stringify(k)}: ${pretty(x, ind + "  ")}`).join(",\n")}\n${ind}}`;
}

export async function examples(): Promise<Record<string, string>> {
  const { SAMPLES } = await import("./sample.ts");
  return Object.fromEntries(SAMPLES.map((s) => [`${s.name}.model.json`, pretty(normalize(s.model as CycleLog)) + "\n"]));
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
