/**
 * check.ts — a zero-dependency conformance checker driven by the generated
 * StructureDefinitions (snapshots) and ValueSets.
 *
 *   const p = loadProfiles(generated);  checkBundle(bundle, p) → Issue[]
 *
 * It reads every rule from the snapshot elements: which elements exist (and which
 * are max 0), cardinality, JSON array-ness (base max), choice types and closed type
 * slices, fixed values, required bindings (membership in the generated ValueSets),
 * maxLength, minValue / maxValue, primitive syntax, closed slicing of Bundle.entry by
 * profile, and the profile of each entry's resource. Invariants are evaluated by key:
 * those with a cy- key by their TypeScript twin in invariants.ts (an unknown cy- key
 * is an issue); the R4 base invariants (ele-1, dom-*, obs-*, bdl-*, ...) are not
 * evaluated, except what the closed structure already decides (empty values are
 * reported; bdl-7's fullUrl uniqueness is cy-b-fullurl).
 */
import { INVARIANTS } from "./invariants.ts";
import { isDate } from "../model-lib.ts";
import { vsConcepts } from "./make-profiles.ts";

type Json = any;
export interface Issue { path: string; rule: string; message: string }
export interface Profiles {
  sd: Map<string, Json>;
  vs: Map<string, Set<string>>;
  idx: Map<string, Index>;
  /** Optional trace: element ids each profile saw used, and the profile each entry's resource matched. */
  trace?: { hits: Map<string, Set<string>>; matched: Map<Json, string> };
}
interface Index { sd: Json; byId: Map<string, Json>; kids: Map<string, Json[]>; fixedCode: { system: string; code: string } | null }

export function loadProfiles(g: { structureDefinitions: Json[]; valueSets: Json[] }): Profiles {
  const sd = new Map<string, Json>(), idx = new Map<string, Index>();
  for (const s of g.structureDefinitions) {
    if (!s.snapshot) throw new Error(`${s.id}: the checker needs snapshots (generate({ snapshot: true }))`);
    sd.set(s.url, s);
    const byId = new Map<string, Json>(), kids = new Map<string, Json[]>();
    for (const e of s.snapshot.element) {
      byId.set(e.id, e);
      const cut = Math.max(e.id.lastIndexOf("."), e.sliceName ? e.id.lastIndexOf(":") : -1);
      if (cut > 0) { const parent = e.id.slice(0, cut); kids.set(parent, [...(kids.get(parent) ?? []), e]); }
    }
    const sys = byId.get(`${s.type}.code.coding.system`)?.fixedUri, code = byId.get(`${s.type}.code.coding.code`)?.fixedCode;
    idx.set(s.url, { sd: s, byId, kids, fixedCode: sys && code ? { system: sys, code } : null });
  }
  return { sd, vs: new Map(g.valueSets.map((v) => [v.url, vsConcepts(v)])), idx };
}

const RE: Record<string, RegExp> = {
  dateTime: /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1])(T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?(Z|(\+|-)((0[0-9]|1[0-3]):[0-5][0-9]|14:00)))?)?)?$/,
  date: /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)(-(0[1-9]|1[0-2])(-(0[1-9]|[1-2][0-9]|3[0-1]))?)?$/,
  instant: /^([0-9]([0-9]([0-9][1-9]|[1-9]0)|[1-9]00)|[1-9]000)-(0[1-9]|1[0-2])-(0[1-9]|[1-2][0-9]|3[0-1])T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]+)?(Z|(\+|-)((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$/,
  code: /^[^\s]+(\s[^\s]+)*$/u,
  id: /^[A-Za-z0-9\-.]{1,64}$/,
  uri: /^\S*$/u,
  "System.String": /^[A-Za-z0-9\-.]{1,64}$/,
};
const NUMERIC = new Set(["decimal", "integer", "positiveInt", "unsignedInt"]);
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const typeOf = (t: Json) => (t.code.startsWith("http://hl7.org/fhirpath/System.") ? t.code.slice(24) : t.code);
const isPrimitiveType = (t: string) => /^[a-z]/.test(t) || t === "System.String";
const deepEqual = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);

export function checkBundle(bundle: Json, p: Profiles, profileUrl?: string): Issue[] {
  const url = profileUrl ?? [...p.sd.values()].find((s) => s.type === "Bundle")!.url;
  return checkResource(bundle, url, p, bundle, "Bundle");
}

/** Check one resource against one profile. `bundle` is the Bundle it sits in (for Bundle-level rules and references). */
export function checkResource(res: Json, url: string, p: Profiles, bundle: Json | null, where = res?.resourceType ?? "?"): Issue[] {
  const out: Issue[] = [];
  const ix = p.idx.get(url);
  if (!ix) return [{ path: where, rule: "profile", message: `unknown profile ${url}` }];
  if (res?.resourceType !== ix.sd.type) return [{ path: where, rule: "type", message: `${res?.resourceType} is not a ${ix.sd.type}` }];
  // element hits count only for a resource that conforms (slicing tries profiles that fail)
  const outer = p.trace?.hits;
  if (p.trace) p.trace.hits = new Map();
  walk(res, ix.sd.type, ix, p, where, out, true, bundle);
  if (p.trace && outer) {
    if (!out.length || res === bundle) for (const [u, ids] of p.trace.hits) { const h = outer.get(u) ?? new Set<string>(); ids.forEach((x) => h.add(x)); outer.set(u, h); }
    p.trace.hits = outer;
  }
  return out;
}

function walk(node: Json, id: string, ix: Index, p: Profiles, where: string, out: Issue[], isRoot: boolean, bundle: Json | null) {
  const issue = (path: string, rule: string, message: string) => out.push({ path, rule, message });
  if (node === null || typeof node !== "object" || Array.isArray(node)) { issue(where, "structure", "expected an object"); return; }
  const keys = Object.keys(node).filter((k) => !(isRoot && k === "resourceType"));
  if (!keys.length && !isRoot) issue(where, "ele-1", "empty object");
  const kids = (ix.kids.get(id) ?? []).filter((e) => !e.sliceName || e.id.slice(0, e.id.lastIndexOf(":")) !== id);
  const present = new Set<string>();
  for (const key of keys) {
    const primExt = key.startsWith("_");
    const name = primExt ? key.slice(1) : key;
    // find the element: by name, or a choice element by its type suffix
    let el: Json = kids.find((e) => e.id === `${id}.${name}`);
    let type: string | undefined;
    if (el) type = el.type?.length === 1 ? typeOf(el.type[0]) : undefined;
    else for (const c of kids) {
      if (!c.id.endsWith("[x]")) continue;
      const base = c.id.slice(id.length + 1, -3);
      if (!name.startsWith(base)) continue;
      const suffix = name.slice(base.length);
      const t = (c.type ?? []).map(typeOf).find((x: string) => cap(x) === suffix);
      const baseTypes = c.base ? null : null; void baseTypes;
      if (t) { el = c; type = t; break; }
      // a type the profile removed: still an R4 element, so "not allowed" rather than unknown
      if (suffix && /^[A-Z]/.test(suffix)) { el = c; type = undefined; break; }
    }
    const at = `${where}.${key}`;
    if (!el) { issue(at, "element", `${id}.${name} is not an element of R4 ${ix.sd.type}`); continue; }
    if (el.max === "0") { issue(at, "closed", `${el.id} is not allowed (max 0)`); continue; }
    if (el.id.endsWith("[x]") && !type) { issue(at, "type", `${name} is not an allowed type of ${el.id} (${(el.type ?? []).map(typeOf).join(", ")})`); continue; }
    // a closed type slice for this type, if the choice is sliced
    let ctx = el;
    if (el.slicing && el.id.endsWith("[x]")) {
      const s = ix.byId.get(`${el.id}:${name}`);
      if (!s || s.max === "0") { issue(at, "closed", `${el.id}:${name} is not allowed`); continue; }
      ctx = s;
    }
    present.add(el.id);
    if (p.trace) { const h = p.trace.hits.get(ix.sd.url) ?? new Set<string>(); h.add(el.id); h.add(ctx.id); p.trace.hits.set(ix.sd.url, h); }
    const many = (el.base?.max ?? el.max) !== "1";
    const v = node[key];
    if (primExt) {
      // a primitive's id / extension: the element's own children say whether they are allowed
      const vals = many ? v : [v];
      if (many !== Array.isArray(v)) { issue(at, "structure", many ? "must be an array" : "must not be an array"); continue; }
      if (!(ix.kids.get(ctx.id) ?? []).length) { issue(at, "closed", `${ctx.id} has no id or extension in this profile`); continue; }
      vals.forEach((x: Json, i: number) => x != null && walk(x, ctx.id, ix, p, `${at}${many ? `[${i}]` : ""}`, out, false, bundle));
      continue;
    }
    if (many !== Array.isArray(v)) { issue(at, "structure", many ? `must be an array (max ${el.base?.max})` : "must not be an array"); continue; }
    const vals: Json[] = many ? v : [v];
    if (many && !vals.length) issue(at, "ele-1", "empty array");
    if (vals.length > (el.max === "*" ? Infinity : Number(el.max))) issue(at, "cardinality", `${vals.length} values; ${el.id} allows at most ${el.max}`);
    if (vals.length < el.min) issue(at, "cardinality", `${vals.length} values; ${el.id} needs at least ${el.min}`);
    if (el.slicing?.discriminator?.[0]?.type === "profile") { checkSlices(vals, el, ix, p, at, out, bundle); continue; }
    vals.forEach((x, i) => value(x, ctx, type ?? typeOf(ctx.type[0]), ix, p, `${at}${many ? `[${i}]` : ""}`, out, bundle));
  }
  for (const c of kids) if (c.min >= 1 && !present.has(c.id)) issue(where, "cardinality", `missing ${c.id} (min ${c.min})`);
  if (isRoot) for (const con of ix.byId.get(id)?.constraint ?? []) {
    if (!String(con.key).startsWith("cy-")) continue; // R4 base invariants: not evaluated
    const inv = INVARIANTS.get(con.key);
    if (!inv) { issue(where, con.key, "no implementation of this invariant"); continue; }
    let ok = false;
    try { ok = inv.check({ res: node, bundle }); } catch { ok = false; }
    if (!ok) issue(where, con.key, inv.human);
  }
}

function value(v: Json, el: Json, type: string, ix: Index, p: Profiles, at: string, out: Issue[], bundle: Json | null) {
  const issue = (rule: string, message: string) => out.push({ path: at, rule, message });
  if (v === null || v === undefined) { issue("structure", "null"); return; }
  const fixedKey = Object.keys(el).find((k) => k.startsWith("fixed"));
  if (fixedKey && !deepEqual(el[fixedKey], v)) issue("fixed", `${JSON.stringify(v)} is not the fixed value ${JSON.stringify(el[fixedKey])} of ${el.id}`);
  const patternKey = Object.keys(el).find((k) => k.startsWith("pattern"));
  if (patternKey) issue("pattern", `${el.id}: pattern values are not evaluated by this checker`);
  if (type === "Resource") {
    const prof = el.type?.[0]?.profile;
    if (!prof?.length) { issue("closed", `${el.id} is a resource with no profile`); return; }
    for (const u of prof) out.push(...checkResource(v, u, p, bundle, at));
    return;
  }
  if (isPrimitiveType(type)) {
    if (NUMERIC.has(type)) {
      if (typeof v !== "number" || !Number.isFinite(v)) return issue("type", `${JSON.stringify(v)} is not a ${type}`);
      if (type !== "decimal" && !Number.isInteger(v)) return issue("type", `${v} is not an integer`);
      const lo = el.minValueDecimal ?? el.minValueInteger, hi = el.maxValueDecimal ?? el.maxValueInteger;
      if (lo != null && v < lo) issue("minValue", `${v} is below ${lo}`);
      if (hi != null && v > hi) issue("maxValue", `${v} is above ${hi}`);
    } else if (type === "boolean") { if (typeof v !== "boolean") issue("type", `${JSON.stringify(v)} is not a boolean`); }
    else {
      if (typeof v !== "string" || v === "") return issue("type", `${JSON.stringify(v)} is not a non-empty ${type}`);
      if (RE[type] && !RE[type].test(v)) issue("type", `${JSON.stringify(v)} is not a valid ${type}`);
      // a full date must be a real calendar date (R4: "SHALL be valid dates"; 2026-02-30 matches the regex)
      else if ((type === "date" || type === "dateTime" || type === "instant") && v.length >= 10 && !isDate(v.slice(0, 10))) issue("type", `${v} is not a calendar date`);
      if (el.maxLength != null && [...v].length > el.maxLength) issue("maxLength", `${[...v].length} characters; ${el.id} allows ${el.maxLength}`);
    }
    if (el.binding?.strength === "required" && type === "code") {
      const set = p.vs.get(el.binding.valueSet);
      if (set && ![...set].some((k) => k.endsWith(`|${v}`))) issue("binding", `${v} is not in ${el.binding.valueSet}`);
    }
    return;
  }
  // complex: a binding on a CodeableConcept, then its children
  if (el.binding?.strength === "required") {
    const set = p.vs.get(el.binding.valueSet);
    const codings: Json[] = type === "CodeableConcept" ? v?.coding ?? [] : type === "Coding" ? [v] : type === "Quantity" ? [v] : [];
    if (set && !codings.some((c) => set.has(`${c?.system}|${c?.code}`))) issue("binding", `${JSON.stringify(codings.map((c) => `${c?.system}|${c?.code}`))} is not in ${el.binding.valueSet}`);
  }
  walk(v, el.id, ix, p, at, out, false, bundle);
}

/** Closed slicing by profile: each item conforms to exactly one slice's profile; then per-slice counts. */
function checkSlices(items: Json[], el: Json, ix: Index, p: Profiles, at: string, out: Issue[], bundle: Json | null) {
  const slices = (ix.kids.get(el.id) ?? []).filter((e) => e.sliceName && e.id === `${el.id}:${e.sliceName}`);
  const counts = new Map<string, number>();
  items.forEach((item, i) => {
    const where = `${at}[${i}]`;
    const res = item?.resource;
    const tried: { s: Json; issues: Issue[] }[] = [];
    for (const s of slices) {
      const prof = ix.byId.get(`${s.id}.resource`)?.type?.[0]?.profile?.[0];
      const target = prof && p.idx.get(prof);
      if (!target || target.sd.type !== res?.resourceType) continue;
      // fast discriminator: a profile that fixes Observation.code only matches that code
      const fc = target.fixedCode, c = res?.code?.coding;
      if (fc && !(Array.isArray(c) && c.some((x: Json) => x?.system === fc.system && x?.code === fc.code))) continue;
      tried.push({ s, issues: checkResource(res, prof, p, bundle, `${where}.resource`) });
    }
    const hits = tried.filter((t) => !t.issues.length);
    if (hits.length === 1) {
      counts.set(hits[0].s.id, (counts.get(hits[0].s.id) ?? 0) + 1);
      if (p.trace) p.trace.matched.set(res, ix.byId.get(`${hits[0].s.id}.resource`).type[0].profile[0]);
      walkEntry(item, hits[0].s.id, ix, p, where, out, bundle);
      return;
    }
    if (hits.length > 1) { out.push({ path: where, rule: "slicing", message: `matches several profiles: ${hits.map((h) => h.s.sliceName).join(", ")}` }); return; }
    // no profile: report the closest candidate's issues, so the reason is visible
    const best = tried.sort((a, b) => a.issues.length - b.issues.length)[0];
    out.push({ path: where, rule: "slicing", message: `conforms to no entry profile (closed)${best ? `; closest ${best.s.sliceName}` : `; no ${res?.resourceType} profile matches its code`}` });
    if (best) out.push(...best.issues);
    walkEntry(item, best?.s.id ?? slices[0].id, ix, p, where, out, bundle);
  });
  for (const s of slices) {
    const n = counts.get(s.id) ?? 0;
    if (n < s.min) out.push({ path: at, rule: "cardinality", message: `${n} ${s.sliceName} entries; at least ${s.min}` });
    if (s.max !== "*" && n > Number(s.max)) out.push({ path: at, rule: "cardinality", message: `${n} ${s.sliceName} entries; at most ${s.max}` });
  }
}
/** The entry's own elements (fullUrl, search, ...) under its slice; the resource was checked by slicing. */
function walkEntry(item: Json, sliceId: string, ix: Index, p: Profiles, where: string, out: Issue[], bundle: Json | null) {
  const { resource, ...rest } = item ?? {};
  const tmp: Issue[] = [];
  walk({ ...rest, ...(resource ? { resource: { resourceType: "__skip" } } : {}) }, sliceId, ix, p, where, tmp, false, bundle);
  out.push(...tmp.filter((x) => !x.path.startsWith(`${where}.resource`)));
}
