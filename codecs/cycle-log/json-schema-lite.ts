/**
 * json-schema-lite.ts — test support: a JSON Schema 2020-12 validator for exactly
 * the keywords model.schema.json uses. No dependencies.
 *
 * Assertions: $ref (local "#/$defs/..." only), type, const, enum, oneOf, anyOf,
 * allOf, not, properties, additionalProperties, required, items, minItems, maxItems,
 * minLength, maxLength (Unicode code points), pattern (ECMA-262, u flag),
 * minimum, maximum, propertyNames, maxProperties.
 * Annotations (ignored): $schema, $id, $defs, $comment, title, description, examples.
 * Any other keyword throws, so the schema cannot silently use one this validator ignores.
 */

type S = Record<string, any> | boolean;
export interface SchemaError { path: string; message: string }

const ANNOTATIONS = new Set(["$schema", "$id", "$defs", "$comment", "title", "description", "examples"]);
const ASSERTIONS = new Set(["$ref", "type", "const", "enum", "oneOf", "anyOf", "allOf", "not", "properties", "additionalProperties", "required",
  "items", "minItems", "maxItems", "minLength", "maxLength", "pattern", "minimum", "maximum", "propertyNames", "maxProperties"]);
export const KEYWORDS = [...ASSERTIONS, ...ANNOTATIONS];

const typeOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v;
const isType = (v: unknown, t: string) => { const a = typeOf(v); return a === t || (t === "number" && a === "integer"); };
const eq = (a: unknown, b: unknown) => a === b || (typeof a === "object" && a !== null && JSON.stringify(a) === JSON.stringify(b));

export function compile(root: Record<string, any>) {
  const regex = new Map<string, RegExp>();
  const re = (p: string) => { let r = regex.get(p); if (!r) { r = new RegExp(p, "u"); regex.set(p, r); } return r; };
  const refs = new Map<string, any>();
  const resolve = (ref: string) => refs.get(ref) ?? refs.set(ref, resolveRef(ref)).get(ref);
  const resolveRef = (ref: string) => {
    const m = /^#\/\$defs\/([^/]+)$/.exec(ref);
    if (!m || !root.$defs?.[m[1]]) throw new Error(`unsupported or unknown $ref ${ref}`);
    return root.$defs[m[1]];
  };

  const seen = new WeakSet<object>();
  const constSets = new WeakMap<object, Set<unknown> | null>();
  /** A oneOf of plain {const} branches (annotations aside) is a set lookup; distinct consts make "exactly one" the same as "any". */
  const constSet = (branches: S[]) => {
    if (!constSets.has(branches)) {
      const plain = branches.every((b) => typeof b === "object" && "const" in b && typeof b.const !== "object" && Object.keys(b).every((k) => k === "const" || ANNOTATIONS.has(k)));
      const set = plain ? new Set(branches.map((b: any) => b.const)) : null;
      constSets.set(branches, set && set.size === branches.length ? set : null);
    }
    return constSets.get(branches)!;
  };
  /** Checks v against s. With `out`, records every error; without, stops at the first and returns false. */
  function check(s: S, v: unknown, path: string, out: SchemaError[] | null): boolean {
    if (s === true) return true;
    let ok = true;
    const err = (message: () => string) => { ok = false; if (out) out.push({ path, message: message() }); return !out; };
    if (s === false) { err(() => "no value is allowed here"); return false; }
    if (!seen.has(s)) { for (const k in s) if (!ASSERTIONS.has(k) && !ANNOTATIONS.has(k)) throw new Error(`keyword ${k} is not supported`); seen.add(s); }
    if (s.$ref && !check(resolve(s.$ref), v, path, out) && (ok = false, !out)) return false;
    if (s.type !== undefined) { const ts = Array.isArray(s.type) ? s.type : [s.type]; if (!ts.some((t: string) => isType(v, t)) && err(() => `${JSON.stringify(v)?.slice(0, 60)} is not of type ${ts.join(" or ")}`)) return false; }
    if ("const" in s && !eq(v, s.const) && err(() => `must be ${JSON.stringify(s.const)}`)) return false;
    if (s.enum && !s.enum.some((x: unknown) => eq(x, v)) && err(() => `${JSON.stringify(v)?.slice(0, 60)} is not one of the ${s.enum.length} allowed values`)) return false;
    if (s.allOf) for (const x of s.allOf) if (!check(x, v, path, out) && (ok = false, !out)) return false;
    const passes = (x: S) => check(x, v, path, null);
    const why = (x: S) => { const o: SchemaError[] = []; check(x, v, path, o); return `${o[0]?.path} ${o[0]?.message}`; };
    if (s.anyOf && !s.anyOf.some(passes) && err(() => `matches none of anyOf: ${s.anyOf.map(why).join(" / ")}`)) return false;
    if (s.oneOf) { const consts = constSet(s.oneOf); const n = consts ? (consts.has(v as any) ? 1 : 0) : s.oneOf.filter(passes).length; if (n !== 1 && err(() => (n ? `matches ${n} oneOf branches` : `matches none of oneOf: ${s.oneOf.map(why).join(" / ")}`))) return false; }
    if (s.not && passes(s.not) && err(() => "matches a schema it must not match")) return false;
    if (typeof v === "string") {
      const n = s.minLength != null || s.maxLength != null ? [...v].length : 0;
      if (s.minLength != null && n < s.minLength && err(() => `shorter than ${s.minLength}`)) return false;
      if (s.maxLength != null && n > s.maxLength && err(() => `longer than ${s.maxLength} characters`)) return false;
      if (s.pattern != null && !re(s.pattern).test(v) && err(() => `does not match ${s.pattern}`)) return false;
    }
    if (typeof v === "number") {
      if (s.minimum != null && v < s.minimum && err(() => `less than ${s.minimum}`)) return false;
      if (s.maximum != null && v > s.maximum && err(() => `greater than ${s.maximum}`)) return false;
    }
    if (Array.isArray(v)) {
      if (s.minItems != null && v.length < s.minItems && err(() => `fewer than ${s.minItems} items`)) return false;
      if (s.maxItems != null && v.length > s.maxItems && err(() => `more than ${s.maxItems} items`)) return false;
      if (s.items !== undefined) for (let i = 0; i < v.length; i++) if (!check(s.items, v[i], out ? `${path}[${i}]` : "", out) && (ok = false, !out)) return false;
    }
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const o = v as Record<string, unknown>, keys = Object.keys(o);
      if (s.maxProperties != null && keys.length > s.maxProperties && err(() => `more than ${s.maxProperties} properties`)) return false;
      for (const r of s.required ?? []) if (!(r in o) && err(() => `missing required ${r}`)) return false;
      for (const k of keys) {
        const p = !out ? "" : path ? `${path}.${k}` : k;
        if (s.propertyNames && !check(s.propertyNames, k, p, null)) {
          ok = false;
          if (!out) return false;
          const o2: SchemaError[] = []; check(s.propertyNames, k, p, o2); out.push({ path: p, message: `property name: ${o2[0]?.message}` });
        }
        const sub = s.properties && k in s.properties ? s.properties[k] : s.additionalProperties;
        if (sub !== undefined && !check(sub, o[k], p, out) && (ok = false, !out)) return false;
      }
    }
    return ok;
  }
  // a fast pass that stops at the first failure; error messages only for invalid input
  return (v: unknown): SchemaError[] => { if (check(root, v, "", null)) return []; const out: SchemaError[] = []; check(root, v, "", out); return out; };
}

/** The keywords a schema actually uses (for documentation and to keep the list above honest). */
export function keywordsUsed(s: unknown, acc = new Set<string>(), inProps = false): Set<string> {
  if (Array.isArray(s)) s.forEach((x) => keywordsUsed(x, acc));
  else if (s && typeof s === "object") for (const [k, x] of Object.entries(s)) {
    if (!inProps) acc.add(k);
    if (k === "const" || k === "enum" || k === "examples" || k === "required") continue;
    keywordsUsed(x, acc, k === "properties" || k === "$defs");
  }
  return acc;
}
