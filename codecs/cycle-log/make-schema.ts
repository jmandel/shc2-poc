/**
 * make-schema.ts — derives model.schema.json (JSON Schema 2020-12) for the closed FHIR R4
 * `cycle-log` card-contents contract (`{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }`)
 * from `model.d.ts` and `model-lib.ts`, and verifies example freshness.
 *
 *   bun make-schema.ts --write    writes model.schema.json and examples/*.model.json
 *   bun make-schema.ts            reports whether the files are current
 */
import {
  CONDITION_STATUS, LIMITS, MAX_DATE, MAX_DAYS, MAX_FACTS, MIN_DATE, SHL_LIMITS,
  SOURCE_NAME_MAX, SOURCE_VERSION_MAX, SYS, normalize, type CycleLog,
} from "./model-lib.ts";

export const SCHEMA_ID = "https://lab.smarthealth.cards/codecs/cycle-log/model.schema.json";
export const TYPES_URL = "https://lab.smarthealth.cards/codecs/cycle-log/model.d.ts";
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
  if (at >= 0) for (const m of body.slice(at).matchAll(/@(\w+)\s*([^@]*)/g)) tags.push([m[1], m[2].replace(/\s+/g, " ").trim()]);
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
const fail = (msg: string): never => { throw new Error(`make-schema: model.d.ts and model-lib.ts disagree: ${msg}`); };

/* ------------------------------------------------------------------ */
/* Schema builders                                                     */
/* ------------------------------------------------------------------ */

type S = Record<string, any>;
const ref = (name: string): S => ({ $ref: `#/$defs/${name}` });
const firstSentence = (t: string) => { const m = /^(.+?\.)(\s|$)/.exec(t); return (m ? m[1] : t).replace(/\.$/, ""); };
const annotate = (doc: Doc): S => {
  const ex = tag(doc, "example").map((e) => JSON.parse(e));
  return { title: firstSentence(doc.text), description: doc.text, ...(ex.length ? { examples: ex } : {}) };
};

function checkLimitTags(where: string, doc: Doc, s: S, defs: S) {
  for (const kw of ["minimum", "maximum", "maxLength", "minItems", "maxItems"]) for (const v of tag(doc, kw)) {
    const found: number[] = [];
    const walk = (x: any, depth: number) => {
      if (!x || typeof x !== "object") return;
      if (typeof x[kw] === "number") found.push(x[kw]);
      if (x.$ref && depth < 2) walk(defs[x.$ref.split("/").pop()], depth + 1);
      for (const [k, y] of Object.entries(x)) if (k !== "$ref") walk(y, depth);
    };
    walk(s, 0);
    if (!found.includes(Number(v))) fail(`${where} has @${kw} ${v}, derived schema has ${found.length ? found.join(", ") : "none"}`);
  }
}

function obj(iface: string, props: Record<string, S>, defs: S, extra: S = {}): S {
  const d = decl(iface);
  if (d.kind !== "interface") fail(`${iface} is not an interface`);
  const names = d.fields!.map((f) => f.name);
  const missing = names.filter((n) => !(n in props)), unknown = Object.keys(props).filter((n) => !names.includes(n));
  if (missing.length || unknown.length) fail(`${iface}: fields in model.d.ts without a schema: [${missing}], schema properties not in model.d.ts: [${unknown}]`);
  const properties: S = {};
  for (const f of d.fields!) {
    const s = props[f.name];
    checkLimitTags(`${iface}.${f.name}`, f.doc, s, defs);
    properties[f.name] = { ...annotate(f.doc), ...s };
  }
  const required = d.fields!.filter((f) => !f.optional).map((f) => f.name);
  return {
    ...annotate(d.doc),
    type: "object",
    ...extra,
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

function enumDef(alias: string, values: readonly string[]): S {
  const d = decl(alias);
  const got = (d.members ?? []).map((m) => m.value);
  if (JSON.stringify(got) !== JSON.stringify([...values])) fail(`${alias} is [${got.join(", ")}], expected [${values.join(", ")}]`);
  for (const m of d.members!) {
    if (!m.doc.text) fail(`${alias} "${m.value}" has no description`);
  }
  return {
    ...annotate(d.doc),
    type: "string",
    oneOf: d.members!.map((m) => ({ const: m.value, description: m.doc.text })),
  };
}

/* ------------------------------------------------------------------ */
/* The cross-field rules                                               */
/* ------------------------------------------------------------------ */

/** Cross-field rules enforced by `cycle-log.wasm` beyond JSON Schema structural checks. */
export const CROSS_FIELD_RULES: { id: string; rule: string }[] = [
  { id: "date-span", rule: `Across all daily series, intervals and answers, recorded dates span at most ${MAX_DAYS.toLocaleString("en-US")} days from earliest to latest, and every interval has \`start\` ≤ \`end\`.` },
  { id: "calendar-date", rule: "Every full calendar date (`DailyDateTime`, `CalendarDate`, `FhirInstant`, and full dates in `PartialDate` / `ProcedureDateTime`) is a real Gregorian date (no 2026-02-30; 29 February only in leap years)." },
  { id: "decimal-precision", rule: `Temperature readings (BBT, skin temperature) have at most 2 decimal places; medication doses and custom quantities have at most ${LIMITS.quantityMaxScale} decimal places.` },
  { id: "snomed-check-digit", rule: "A SNOMED CT `Coding` (`system: \"http://snomed.info/sct\"`) has a 6-18 digit concept id passing the Verhoeff check digit with partition 00 or 10 (not a description or relationship id)." },
  { id: "no-unpaired-surrogates", rule: "Codes, displays, texts and names contain no unpaired UTF-16 surrogate (possible only through a `\\ud800`-style escape in JSON text)." },
  { id: "display-consistency", rule: `For non-built-in coded concepts, every occurrence of the same \`(system, code)\` with a \`display\` must agree on the same display, and every occurrence with \`text\` must agree on the same text; \`text\` is not allowed on built-in concepts; at most ${LIMITS.maxLabels} distinct escape labels (displays, coded texts, and text-only concepts) may appear on a card.` },
  { id: "unique-custom-code", rule: "Each custom series has a different `code` (distinct `(system, code)` or distinct text-only `text`)." },
  { id: "entries", rule: "A temperature reading's `reading-exclusion-reason` component is allowed only alongside `reading-excluded = true`." },
  { id: "component-reading", rule: `A components series declares 1-${LIMITS.maxComponents} components with distinct codes; each reading records at least one component with no duplicate code and a consistent value type and unit across the card.` },
  { id: "vital-sign-profile", rule: "A custom series whose code has its own R4 vital-signs profile carries the `vital-signs` category and conforms to that profile's value type and UCUM unit (e.g., 85354-9 BP panel components 8480-6 and 8462-4 in mm[Hg])." },
  { id: "fact-limit", rule: `The Bundle carries at most ${MAX_FACTS.toLocaleString("en-US")} clinical facts in all, exactly 1 Patient, at most 1 Device, unique entry fullUrls, and all internal references resolving to the Bundle's Patient or Device.` },
  { id: "number-spelling", rule: "In JSON text, integer fields (pain, volume, sleep, numeric answers) have no decimal point; decimals never use `-0`, `-0.0`, or scientific notation." },
];

/* ------------------------------------------------------------------ */
/* The schema                                                          */
/* ------------------------------------------------------------------ */

export function buildSchema(typesSrc?: string): S {
  TYPES = readTypes(typesSrc ?? require("node:fs").readFileSync(TYPES_PATH, "utf8"));
  const defs: S = {};

  if (MIN_DATE !== "2000-01-01" || MAX_DATE !== "2099-12-31") fail("MIN_DATE/MAX_DATE mismatch");

  const codeChar = "[^\\s\\x00-\\x1f\\x7f]";
  const text = (max: number): S => ({
    type: "string",
    minLength: 1,
    maxLength: max,
    pattern: "^[^\\s\\x00-\\x1f\\x7f](?:[^\\x00-\\x1f\\x7f]*[^\\s\\x00-\\x1f\\x7f])?$",
  });
  const asciiUri = (max: number): S => ({
    type: "string",
    minLength: 1,
    maxLength: max,
    pattern: "^[\\x21-\\x7e]+$",
  });

  const CAL_DATE = "20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])";
  const HIST_YEAR = "(19[0-9]{2}|20[0-9]{2}|21[0-4][0-9]|2150)";
  const TIME_TZ_STRICT = "([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](Z|(?!-00:00$)[+-](0[0-9]|1[0-4]):(00|15|30|45))";

  defs.FhirId = { ...annotate(decl("FhirId").doc), type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9\\-.]{1,64}$" };
  defs.FhirInstant = { ...annotate(decl("FhirInstant").doc), type: "string", pattern: `^${CAL_DATE}T${TIME_TZ_STRICT}$` };
  defs.CalendarDate = { ...annotate(decl("CalendarDate").doc), type: "string", pattern: `^${CAL_DATE}$` };
  defs.DailyDateTime = { ...annotate(decl("DailyDateTime").doc), type: "string", pattern: `^${CAL_DATE}(T${TIME_TZ_STRICT})?$` };
  defs.PartialDate = { ...annotate(decl("PartialDate").doc), type: "string", pattern: `^${HIST_YEAR}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?)?$` };
  defs.ProcedureDateTime = { ...annotate(decl("ProcedureDateTime").doc), type: "string", pattern: `^${HIST_YEAR}(-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01])(T${TIME_TZ_STRICT})?)?)?$` };

  defs.ConditionClinicalStatus = enumDef("ConditionClinicalStatus", CONDITION_STATUS);
  defs.MedicationStatementStatus = enumDef("MedicationStatementStatus", ["completed", "not-taken"]);

  defs.ShlInput = obj("ShlInput", {
    url: { type: "string", minLength: 1, maxLength: SHL_LIMITS.urlMaxBytes, pattern: "^(?!https://$)[^\\x00]+$" },
    key: { type: "string", minLength: 43, maxLength: 43, pattern: "^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$" },
    exp: { type: "integer", minimum: 0 },
    flag: { type: "string", minLength: 1, maxLength: SHL_LIMITS.flagMaxBytes, pattern: "^[^\\x00]+$" },
    label: { type: "string", minLength: 1, maxLength: SHL_LIMITS.labelMaxBytes, pattern: "^[^\\x00]+$" },
    v: { type: "integer", const: 1, minimum: 1, maximum: 1 },
  }, defs);

  defs.Shc2CycleLogSubsettedTag = obj("Shc2CycleLogSubsettedTag", {
    system: { type: "string", const: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue" },
    code: { type: "string", const: "SUBSETTED" },
    display: { type: "string", const: "subsetted" },
  }, defs);

  defs.Shc2CycleLogBundleMeta = obj("Shc2CycleLogBundleMeta", {
    profile: {
      type: "array",
      minItems: 1,
      maxItems: 2,
      items: {
        type: "string",
        enum: [
          "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle",
          "https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle",
        ],
      },
    },
    tag: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogSubsettedTag") },
  }, defs, {
    anyOf: [{ required: ["profile"] }, { required: ["tag"] }],
  });

  defs.Shc2CycleLogResourceMeta = obj("Shc2CycleLogResourceMeta", {
    profile: {
      type: "array",
      minItems: 1,
      maxItems: 2,
      items: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        pattern: "^https://lab\\.smarthealth\\.cards/StructureDefinition/(?:shc2-)?cycle-log-[A-Za-z0-9\\-.]+$",
      },
    },
  }, defs);

  defs.Shc2CycleLogReference = obj("Shc2CycleLogReference", {
    reference: asciiUri(512),
  }, defs);

  defs.Shc2CycleLogCoding = obj("Shc2CycleLogCoding", {
    system: { type: "string", minLength: 3, maxLength: LIMITS.systemMaxChars, pattern: "^[A-Za-z][A-Za-z0-9+.-]*:[\\x21-\\x7b\\x7d\\x7e]+$" },
    code: { type: "string", minLength: 1, maxLength: LIMITS.codeMaxChars, pattern: `^${codeChar}+(?: ${codeChar}+)*$` },
    display: text(LIMITS.labelMaxChars),
  }, defs);

  defs.Shc2CycleLogCodeableConcept = obj("Shc2CycleLogCodeableConcept", {
    coding: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogCoding") },
    text: text(LIMITS.labelMaxChars),
  }, defs, {
    anyOf: [{ required: ["coding"] }, { required: ["text"] }],
  });

  defs.Shc2CycleLogQuantity = obj("Shc2CycleLogQuantity", {
    value: { type: "number" },
    unit: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
    system: { type: "string", const: SYS.ucum },
    code: { type: "string", minLength: 1, maxLength: LIMITS.unitMaxChars, pattern: "^[\\x21-\\x7e]+$" },
  }, defs);

  defs.Shc2CycleLogPeriod = obj("Shc2CycleLogPeriod", {
    start: ref("CalendarDate"),
    end: ref("CalendarDate"),
  }, defs);

  defs.Shc2CycleLogHumanName = obj("Shc2CycleLogHumanName", {
    family: text(64),
    given: { type: "array", minItems: 1, maxItems: 3, items: text(64) },
  }, defs, {
    anyOf: [{ required: ["family"] }, { required: ["given"] }],
  });

  defs.Shc2CycleLogPatient = obj("Shc2CycleLogPatient", {
    resourceType: { type: "string", const: "Patient" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogResourceMeta"),
    name: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogHumanName") },
    birthDate: ref("PartialDate"),
  }, defs, {
    anyOf: [{ required: ["id"] }, { required: ["name"] }, { required: ["birthDate"] }],
  });

  defs.Shc2CycleLogDeviceName = obj("Shc2CycleLogDeviceName", {
    name: text(SOURCE_NAME_MAX),
    type: { type: "string", const: "user-friendly-name" },
  }, defs);

  defs.Shc2CycleLogDeviceVersion = obj("Shc2CycleLogDeviceVersion", {
    value: text(SOURCE_VERSION_MAX),
  }, defs);

  defs.Shc2CycleLogDevice = obj("Shc2CycleLogDevice", {
    resourceType: { type: "string", const: "Device" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogResourceMeta"),
    deviceName: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogDeviceName") },
    version: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogDeviceVersion") },
  }, defs);

  defs.Shc2CycleLogConditionStatusCoding = obj("Shc2CycleLogConditionStatusCoding", {
    system: { type: "string", const: SYS.conditionClinical },
    code: ref("ConditionClinicalStatus"),
    display: text(LIMITS.labelMaxChars),
  }, defs);

  defs.Shc2CycleLogConditionStatus = obj("Shc2CycleLogConditionStatus", {
    coding: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogConditionStatusCoding") },
  }, defs);

  defs.Shc2CycleLogCondition = obj("Shc2CycleLogCondition", {
    resourceType: { type: "string", const: "Condition" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogResourceMeta"),
    clinicalStatus: ref("Shc2CycleLogConditionStatus"),
    code: ref("Shc2CycleLogCodeableConcept"),
    subject: ref("Shc2CycleLogReference"),
    onsetDateTime: ref("PartialDate"),
    asserter: ref("Shc2CycleLogReference"),
  }, defs);

  defs.Shc2CycleLogProcedure = obj("Shc2CycleLogProcedure", {
    resourceType: { type: "string", const: "Procedure" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogResourceMeta"),
    status: { type: "string", const: "completed" },
    code: ref("Shc2CycleLogCodeableConcept"),
    subject: ref("Shc2CycleLogReference"),
    performedDateTime: ref("ProcedureDateTime"),
  }, defs);

  defs.Shc2CycleLogDoseAndRate = obj("Shc2CycleLogDoseAndRate", {
    doseQuantity: ref("Shc2CycleLogQuantity"),
  }, defs);

  defs.Shc2CycleLogDosage = obj("Shc2CycleLogDosage", {
    doseAndRate: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogDoseAndRate") },
  }, defs);

  defs.Shc2CycleLogMedicationStatement = obj("Shc2CycleLogMedicationStatement", {
    resourceType: { type: "string", const: "MedicationStatement" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogResourceMeta"),
    status: ref("MedicationStatementStatus"),
    medicationCodeableConcept: ref("Shc2CycleLogCodeableConcept"),
    subject: ref("Shc2CycleLogReference"),
    effectiveDateTime: ref("DailyDateTime"),
    dosage: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogDosage") },
  }, defs);

  defs.Shc2CycleLogVitalCategoryCoding = obj("Shc2CycleLogVitalCategoryCoding", {
    system: { type: "string", const: "http://terminology.hl7.org/CodeSystem/observation-category" },
    code: { type: "string", const: "vital-signs" },
    display: { type: "string", const: "Vital Signs" },
  }, defs);

  defs.Shc2CycleLogVitalCategory = obj("Shc2CycleLogVitalCategory", {
    coding: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogVitalCategoryCoding") },
  }, defs);

  defs.Shc2CycleLogObservationComponent = obj("Shc2CycleLogObservationComponent", {
    code: ref("Shc2CycleLogCodeableConcept"),
    valueBoolean: { type: "boolean" },
    valueCodeableConcept: ref("Shc2CycleLogCodeableConcept"),
    valueQuantity: ref("Shc2CycleLogQuantity"),
  }, defs, {
    oneOf: [
      { required: ["valueBoolean"] },
      { required: ["valueCodeableConcept"] },
      { required: ["valueQuantity"] },
    ],
  });

  defs.Shc2CycleLogObservation = obj("Shc2CycleLogObservation", {
    resourceType: { type: "string", const: "Observation" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogResourceMeta"),
    status: { type: "string", const: "final" },
    category: { type: "array", minItems: 1, maxItems: 1, items: ref("Shc2CycleLogVitalCategory") },
    code: ref("Shc2CycleLogCodeableConcept"),
    subject: ref("Shc2CycleLogReference"),
    effectiveDateTime: ref("DailyDateTime"),
    effectivePeriod: ref("Shc2CycleLogPeriod"),
    valueBoolean: { type: "boolean" },
    valueCodeableConcept: ref("Shc2CycleLogCodeableConcept"),
    valueQuantity: ref("Shc2CycleLogQuantity"),
    device: ref("Shc2CycleLogReference"),
    component: { type: "array", minItems: 1, maxItems: LIMITS.maxComponents, items: ref("Shc2CycleLogObservationComponent") },
  }, defs, {
    allOf: [
      { oneOf: [{ required: ["effectiveDateTime"] }, { required: ["effectivePeriod"] }] },
      {
        anyOf: [
          { required: ["valueBoolean"] },
          { required: ["valueCodeableConcept"] },
          { required: ["valueQuantity"] },
          { required: ["component"] },
        ],
      },
    ],
  });

  defs.Shc2CycleLogBundleResource = {
    ...annotate(decl("Shc2CycleLogBundleResource").doc),
    oneOf: [
      ref("Shc2CycleLogPatient"),
      ref("Shc2CycleLogDevice"),
      ref("Shc2CycleLogCondition"),
      ref("Shc2CycleLogProcedure"),
      ref("Shc2CycleLogMedicationStatement"),
      ref("Shc2CycleLogObservation"),
    ],
  };

  defs.Shc2CycleLogBundleEntry = obj("Shc2CycleLogBundleEntry", {
    fullUrl: asciiUri(512),
    resource: ref("Shc2CycleLogBundleResource"),
  }, defs);

  defs.Shc2CycleLogBundle = obj("Shc2CycleLogBundle", {
    resourceType: { type: "string", const: "Bundle" },
    id: ref("FhirId"),
    meta: ref("Shc2CycleLogBundleMeta"),
    type: { type: "string", const: "collection" },
    timestamp: ref("FhirInstant"),
    entry: { type: "array", minItems: 1, items: ref("Shc2CycleLogBundleEntry") },
  }, defs);

  const root = obj("Shc2CycleLogCardContents", {
    bundle: ref("Shc2CycleLogBundle"),
    shlink: ref("ShlInput"),
  }, defs, {
    anyOf: [{ required: ["bundle"] }, { required: ["shlink"] }],
  });

  const description = [
    root.description,
    "",
    `Derived from model.d.ts (${TYPES_URL}) and codecs/cycle-log/profiles/.`,
    "Cross-field rules also enforced by cycle-log.wasm:",
    ...CROSS_FIELD_RULES.map((r) => `- ${r.id}: ${r.rule}`),
  ].join("\n");

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: SCHEMA_ID,
    ...root,
    title: "cycle-log closed FHIR R4 card contents",
    description,
    $defs: Object.fromEntries(Object.keys(defs).sort().map((k) => [k, defs[k]])),
  };
}

/* ------------------------------------------------------------------ */
/* Examples and output                                                 */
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

/** JSON with objects indented, compact one-line leaf objects, and scalar arrays on one line. */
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

export async function outputs(): Promise<Record<string, string>> {
  const schema = buildSchema();
  const files: Record<string, string> = { "model.schema.json": JSON.stringify(schema, null, 2) + "\n" };
  for (const [name, text] of Object.entries(await examples())) files[`examples/${name}`] = text;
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
