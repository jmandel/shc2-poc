/**
 * r4-structure.ts — a small offline structural checker against the FHIR R4
 * StructureDefinitions (profiles-resources.json + profiles-types.json).
 *
 * What it checks: every JSON property is an element of its resource or data
 * type (choice elements resolved to an allowed type), array-vs-single matches
 * max cardinality, required (min ≥ 1) elements are present, primitive values
 * match the R4 regexes for the types used here, and there are no empty
 * objects, empty arrays, nulls or empty strings.
 *
 * What it does NOT check: invariants (FHIRPath constraints such as bdl-5 or
 * vs-2), terminology bindings, profiles (the guide's or R4's vital signs),
 * fixed/pattern values, or reference resolution. The HL7 validator run
 * (hl7-validate/run.ts) covers those.
 */
export interface ElementDef { path: string; min: number; max: string; types: string[] }
export interface Defs { byPath: Map<string, ElementDef>; children: Map<string, ElementDef[]>; kinds: Map<string, string> }

// Set R4_DEFINITIONS to a directory holding profiles-resources.json and profiles-types.json from
// https://hl7.org/fhir/R4/definitions.json.zip. Tests that need them are skipped when it is unset.
const R4_DEFINITIONS = Bun.env.R4_DEFINITIONS;
export const DEFAULT_DEF_FILES = R4_DEFINITIONS
  ? [`${R4_DEFINITIONS}/profiles-resources.json`, `${R4_DEFINITIONS}/profiles-types.json`]
  : [];

const FHIRPATH: Record<string, string> = {
  "http://hl7.org/fhirpath/System.String": "string",
  "http://hl7.org/fhirpath/System.Boolean": "boolean",
  "http://hl7.org/fhirpath/System.Decimal": "decimal",
  "http://hl7.org/fhirpath/System.Integer": "integer",
};

export async function loadDefs(files = DEFAULT_DEF_FILES): Promise<Defs> {
  const byPath = new Map<string, ElementDef>(), children = new Map<string, ElementDef[]>(), kinds = new Map<string, string>();
  for (const f of files) {
    const bundle = JSON.parse(await Bun.file(f).text());
    for (const { resource: sd } of bundle.entry) {
      if (sd.resourceType !== "StructureDefinition" || sd.derivation !== "specialization" && sd.kind !== "primitive-type") continue;
      if (sd.derivation === "constraint") continue;
      kinds.set(sd.type, sd.kind);
      for (const e of sd.snapshot.element) {
        const def: ElementDef = { path: e.path, min: e.min, max: e.max, types: (e.type ?? []).map((t: any) => FHIRPATH[t.code] ?? t.code) };
        if (e.contentReference) def.types = ["@" + e.contentReference.slice(1)];
        byPath.set(e.path, def);
        const parent = e.path.slice(0, e.path.lastIndexOf("."));
        if (e.path.includes(".")) children.set(parent, [...(children.get(parent) ?? []), def]);
      }
    }
  }
  return { byPath, children, kinds };
}

const RE: Record<string, RegExp> = {
  dateTime: /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1])(T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?(Z|(\+|-)((0[0-9]|1[0-3]):[0-5][0-9]|14:00)))?)?)?$/,
  date: /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1]))?)?$/,
  code: /^[^\s]+(\s[^\s]+)*$/,
  uri: /^\S*$/,
  id: /^[A-Za-z0-9\-.]{1,64}$/,
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function checkResource(res: any, defs: Defs, where = res?.resourceType ?? "?"): string[] {
  const out: string[] = [];
  const type = res?.resourceType;
  if (!type || defs.kinds.get(type) !== "resource") return [`${where}: unknown resource type ${type}`];
  walk(res, type, type, where, defs, out, true);
  return out;
}

function walk(obj: any, defPath: string, typeName: string, where: string, defs: Defs, out: string[], isResource = false) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) { out.push(`${where}: expected an object`); return; }
  const keys = Object.keys(obj).filter((k) => !(isResource && k === "resourceType"));
  if (!keys.length && !isResource) out.push(`${where}: empty object`);
  const present = new Set<string>();
  for (const k of keys) {
    let def = defs.byPath.get(`${defPath}.${k}`);
    let t: string | undefined;
    if (def) {
      if (def.types.length > 1) { out.push(`${where}.${k}: choice element must carry a type suffix`); continue; }
      t = def.types[0];
    } else {
      // choice type: valueQuantity -> value[x] with type Quantity
      const cands = (defs.children.get(defPath) ?? []).filter((d) => d.path.endsWith("[x]"));
      for (const c of cands) {
        const base = c.path.slice(defPath.length + 1, -3);
        if (k.startsWith(base)) {
          const suffix = k.slice(base.length);
          const tt = c.types.find((x) => cap(x) === suffix);
          if (tt) { def = c; t = tt; break; }
        }
      }
      if (!def) { out.push(`${where}.${k}: no element ${defPath}.${k}`); continue; }
    }
    present.add(def.path);
    const v = obj[k];
    const many = def.max !== "1" && def.max !== "0";
    if (def.max === "0") out.push(`${where}.${k}: prohibited`);
    if (many !== Array.isArray(v)) { out.push(`${where}.${k}: ${many ? "must be an array" : "must not be an array"} (max ${def.max})`); continue; }
    const vals = many ? v : [v];
    if (many && !vals.length) out.push(`${where}.${k}: empty array`);
    vals.forEach((x: any, i: number) => checkValue(x, t!, def!.path, `${where}.${k}${many ? `[${i}]` : ""}`, defs, out));
  }
  for (const c of defs.children.get(defPath) ?? []) {
    if (c.min >= 1 && !present.has(c.path)) out.push(`${where}: missing required ${c.path} (min ${c.min})`);
  }
}

function checkValue(v: any, t: string, path: string, where: string, defs: Defs, out: string[]) {
  if (v === null || v === undefined) { out.push(`${where}: null`); return; }
  if (t.startsWith("@")) { walk(v, t.slice(1), t.slice(1), where, defs, out); return; }
  if (t === "Resource") { out.push(...checkResource(v, defs, where)); return; }
  if (t === "BackboneElement" || t === "Element") { walk(v, path, t, where, defs, out); return; }
  const kind = defs.kinds.get(t);
  if (kind === "primitive-type" || t in RE || ["string", "boolean", "decimal", "integer", "positiveInt", "unsignedInt"].includes(t)) {
    const bad = (m: string) => out.push(`${where}: ${JSON.stringify(v)} is not a valid ${t}${m}`);
    switch (t) {
      case "boolean": if (typeof v !== "boolean") bad(""); break;
      case "decimal": if (typeof v !== "number" || !Number.isFinite(v)) bad(""); break;
      case "integer": case "positiveInt": case "unsignedInt":
        if (!Number.isInteger(v) || (t === "positiveInt" && v < 1) || (t === "unsignedInt" && v < 0)) bad(""); break;
      default:
        if (typeof v !== "string" || v === "") bad(" (empty or not a string)");
        else if (RE[t] && !RE[t].test(v)) bad("");
    }
    return;
  }
  if (kind === "complex-type") { walk(v, t, t, where, defs, out); return; }
  out.push(`${where}: unhandled type ${t}`);
}

export function checkBundle(bundle: any, defs: Defs): string[] {
  return checkResource(bundle, defs, "Bundle");
}
