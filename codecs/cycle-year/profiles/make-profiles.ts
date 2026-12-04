/**
 * make-profiles.ts — generates the cycle-year FHIR profiles (R4 StructureDefinitions,
 * differential and snapshot), the ValueSets their bindings use, and a small index.
 *
 * Sources, so the profiles cannot drift from the model:
 * - shapes.ts: what each resource toBundle emits may contain, built from vocab.ts /
 *   model.ts constants (codes, systems, displays, tables, units, ranges, limits);
 * - invariants.ts: the rules stated as FHIRPath (with the checker's TypeScript twin);
 * - the R4 base definitions (r4.ts, R4_DEFINITIONS): every element of every resource
 *   and data type the profiles touch.
 *
 * The closure rule: every element of the base resource, unrolled through its data
 * types down to the primitives the decoder writes (and their id / extension), is
 * either allowed by a rule in shapes.ts (with an explicit cardinality, a fixed value,
 * a binding or a type) or generated as max 0. An element with a descendant rule must
 * have its own rule; a required base element without a rule is an error. So nothing
 * is left open, and nothing is closed by accident.
 *
 *   bun make-profiles.ts --write                  rewrites generated/ (committed; publish.ts reads it)
 *   bun make-profiles.ts --out DIR [--snapshot] [--flat]   writes StructureDefinition/, ValueSet/ (--flat: Type-id.json), index.json, profile-map.json
 *   bun make-profiles.ts                          prints the profiles and their sizes
 */
import { conceptKey, parseConcept } from "../model.ts";
import { INVARIANTS, type Invariant } from "./invariants.ts";
import { isPrimitive, loadR4, type BaseElement, type R4 } from "./r4.ts";
import { BASE_URL, PREFIX, SD_URL, SHAPES, VALUE_SETS, VS_URL, type Rule, type Shape } from "./shapes.ts";
import { RESIDUAL } from "./residual.ts";
import { summaries } from "./summaries.ts";

type Json = any;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const pascal = (s: string) => s.split("-").map(cap).join("");

export interface Generated {
  structureDefinitions: Json[];
  valueSets: Json[];
  index: Json;
  /** For ../hl7-validate/run.ts (PROJECT_PROFILES): the Bundle profile, and the profile of each fixed Observation code. */
  profileMap: { bundle: string | null; byCode: Record<string, string> };
}

/** One profile: differential and snapshot. */
export function buildProfile(shape: Shape, r4: R4): Json {
  const url = SD_URL(shape.name);
  const used = new Set<string>();
  const ruleKeys = Object.keys(shape.rules);
  const snapshot: Json[] = [], differential: Json[] = [];

  /** `alias`: entry-slice ids read the base entry's rules (Bundle.entry:x.fullUrl → Bundle.entry.fullUrl). */
  const visit = (el: BaseElement, id: string, sliceName?: string, alias?: [string, string], extraType?: Json) => {
    const ruleId = alias && id.startsWith(alias[0]) ? alias[1] + id.slice(alias[0].length) : id;
    const rule: Rule | undefined = shape.rules[ruleId];
    if (rule) used.add(ruleId);
    const isRoot = !id.includes(".");
    const allowed = isRoot || !!rule || ruleKeys.some((k) => k.startsWith(ruleId + ".") || k.startsWith(ruleId + ":"));
    if (allowed && !rule && !isRoot) throw new Error(`${shape.name}: ${ruleId} has rules below it but none of its own (give it an explicit cardinality)`);
    if (!allowed && el.min > 0) throw new Error(`${shape.name}: ${id} is required in R4 (min ${el.min}) but has no rule`);
    const types = rule?.types ?? el.types;
    for (const t of types) if (!el.types.includes(t)) throw new Error(`${shape.name}: ${id} type ${t} is not one of ${el.types.join(", ")}`);
    if (allowed && el.contentReference) throw new Error(`${shape.name}: ${id} is a content reference; not supported`);

    const snap: Json = structuredClone(el.def);
    delete snap.mustSupport;
    snap.id = id; snap.path = el.path;
    const diff: Json = { id, path: el.path };
    if (sliceName) { snap.sliceName = sliceName; diff.sliceName = sliceName; }
    const min = allowed ? rule?.min ?? el.min : 0, max = allowed ? rule?.max ?? el.max : "0";
    snap.min = min; snap.max = max;
    if (min !== el.min || sliceName) diff.min = min;
    if (max !== el.max || sliceName) diff.max = max;
    if (allowed && !isRoot) {
      if (types.length !== el.types.length || extraType) {
        const t = (el.def.type ?? []).filter((x: Json) => types.includes(x.code.startsWith("http://hl7.org/fhirpath/System.") ? x.code.slice(24) : x.code))
          .map((x: Json) => (extraType ? { ...x, ...extraType } : x));
        snap.type = t; diff.type = t;
      }
      if (rule?.fixed != null) {
        const t = types[0];
        if (types.length !== 1 || !isPrimitive(r4, [t])) throw new Error(`${shape.name}: fixed value on ${id}, which is not one primitive`);
        snap[`fixed${cap(t)}`] = rule.fixed; diff[`fixed${cap(t)}`] = rule.fixed;
      }
      if (rule?.binding) { snap.binding = { strength: rule.binding.strength, valueSet: rule.binding.valueSet }; diff.binding = snap.binding; }
      if (rule?.maxLength != null) { snap.maxLength = rule.maxLength; diff.maxLength = rule.maxLength; }
      const numT = types[0] === "integer" ? "Integer" : "Decimal";
      if (rule?.minValue != null) { snap[`minValue${numT}`] = rule.minValue; diff[`minValue${numT}`] = rule.minValue; }
      if (rule?.maxValue != null) { snap[`maxValue${numT}`] = rule.maxValue; diff[`maxValue${numT}`] = rule.maxValue; }
    }
    if (isRoot) {
      const cs = shape.invariants.map((k) => {
        const inv: Invariant | undefined = INVARIANTS.get(k);
        if (!inv) throw new Error(`${shape.name}: unknown invariant ${k}`);
        return { key: inv.key, severity: "error", human: inv.human, expression: inv.expression, source: url };
      });
      snap.constraint = [...(snap.constraint ?? []), ...cs];
      diff.constraint = cs;
    }
    if (rule?.slices) {
      const slicing = { discriminator: [{ type: "profile", path: "resource" }], ordered: false, rules: "closed" };
      snap.slicing = slicing; diff.slicing = slicing;
    }
    // type slices for a choice of several complex types
    const typeSliced = allowed && !isRoot && types.length > 1 && ruleKeys.some((k) => k.startsWith(ruleId + ":"));
    if (typeSliced) { const slicing = { discriminator: [{ type: "type", path: "$this" }], ordered: false, rules: "closed" }; snap.slicing = slicing; diff.slicing = slicing; }
    snapshot.push(snap);
    // an entry slice's children inherit the base entry's constraints; only the resource's profile is stated
    if (Object.keys(diff).length > 2 && (!alias || extraType)) differential.push(diff);
    if (!allowed) return;

    if (types.length === 1 || isRoot) {
      for (const c of r4.children({ ...el, types: isRoot ? el.types : types })) visit(c, `${id}.${c.path.slice(el.path.length + 1)}`, undefined, alias);
    }
    if (typeSliced) {
      const base = el.path.slice(el.path.lastIndexOf(".") + 1).replace("[x]", "");
      for (const t of types) {
        const sn = `${base}${cap(t)}`;
        if (!shape.rules[`${ruleId}:${sn}`]) throw new Error(`${shape.name}: ${ruleId} allows ${t} but has no rule for its type slice ${sn}`);
        visit({ ...el, types: [t], def: { ...el.def, type: el.def.type.filter((x: Json) => x.code === t) } }, `${id}:${sn}`, sn, alias);
      }
    }
    if (rule?.slices) for (const s of rule.slices) {
      const sid = `${id}:${s.name}`;
      const sl: Json = { ...structuredClone(el.def), id: sid, path: el.path, sliceName: s.name, min: s.min, max: s.max };
      delete sl.mustSupport;
      snapshot.push(sl); differential.push({ id: sid, path: el.path, sliceName: s.name, min: s.min, max: s.max });
      for (const c of r4.children(el)) {
        const cid = `${sid}.${c.path.slice(el.path.length + 1)}`;
        visit(c, cid, undefined, [sid, id], c.path.endsWith(".resource") ? { profile: [s.profile] } : undefined);
      }
    }
  };
  visit(r4.root(shape.type), shape.type);
  for (const k of ruleKeys) if (!used.has(k)) throw new Error(`${shape.name}: rule ${k} matches no element`);
  return {
    resourceType: "StructureDefinition", id: shape.name, url, version: "0.1.0", name: pascal(shape.name), title: shape.title, status: "draft", experimental: true,
    description: `${shape.description} Closed: every element not listed is max 0. Generated from the cycle-year model (codecs/cycle-year/profiles/make-profiles.ts).`,
    fhirVersion: "4.0.1", kind: "resource", abstract: false, type: shape.type,
    baseDefinition: `http://hl7.org/fhir/StructureDefinition/${shape.type}`, derivation: "constraint",
    snapshot: { element: snapshot }, differential: { element: differential },
  };
}

export function buildValueSet(v: (typeof VALUE_SETS)[number]): Json {
  const bySystem = new Map<string, string[]>();
  for (const k of v.concepts) { const { system, code } = parseConcept(k); bySystem.set(system, [...(bySystem.get(system) ?? []), code]); }
  return {
    resourceType: "ValueSet", id: PREFIX + v.name, url: VS_URL(PREFIX + v.name), version: "0.1.0", name: pascal(PREFIX + v.name), title: v.title, status: "draft", experimental: true,
    description: v.description, compose: { include: [...bySystem].map(([system, codes]) => ({ system, concept: [...new Set(codes)].map((code) => ({ code })) })) },
  };
}

export async function generate(opts: { snapshot?: boolean } = {}): Promise<Generated> {
  const r4 = await loadR4();
  const structureDefinitions = SHAPES.map((s) => {
    const sd = buildProfile(s, r4);
    if (!opts.snapshot) { const { snapshot, ...rest } = sd; void snapshot; return rest; }
    return sd;
  });
  const valueSets = VALUE_SETS.map(buildValueSet);
  const index = {
    note: "The cycle-year codec's closed FHIR R4 profiles: a Bundle conforms when it is exactly what the codec can emit. Generated from the model; see codecs/cycle-year/profiles/PROFILES.md.",
    profiles: SHAPES.map((s) => ({ name: s.name, title: s.title, url: SD_URL(s.name), type: s.type, model: s.model, description: s.description })),
    valueSets: VALUE_SETS.map((v) => ({ name: PREFIX + v.name, title: v.title, url: VS_URL(PREFIX + v.name), concepts: v.concepts.length })),
    codeSystem: `${BASE_URL}/CodeSystem/cycle-year (written by ../make-codesystem.ts, not here)`,
  };
  const byCode: Record<string, string> = {};
  for (const sd of structureDefinitions) {
    const el = (id: string) => (sd.differential.element as Json[]).find((e) => e.id === id);
    const sys = el(`${sd.type}.code.coding.system`)?.fixedUri, code = el(`${sd.type}.code.coding.code`)?.fixedCode;
    if (sd.type === "Observation" && sys && code) byCode[`${sys}|${code}`] = sd.url;
  }
  const profileMap = { bundle: SD_URL(`${PREFIX}bundle`), byCode };
  return { structureDefinitions, valueSets, index, profileMap };
}
/** The set of concepts a generated ValueSet holds, as "system|code". */
export const vsConcepts = (vsJson: Json) => new Set<string>(vsJson.compose.include.flatMap((i: Json) => i.concept.map((c: Json) => `${i.system}|${c.code}`)));
void conceptKey;

/**
 * The committed output (generated/): the differentials, the ValueSets, index.json (with the
 * residual rules), summaries.json and profile-map.json, flat (Type-id.json), the layout the HL7
 * validator loads as an IG. Profiles and value sets are minified; the rest is indented.
 */
export async function outputs(): Promise<Record<string, string>> {
  const g = await generate();
  const out: Record<string, string> = {};
  for (const sd of g.structureDefinitions) out[`StructureDefinition-${sd.id}.json`] = JSON.stringify(sd) + "\n";
  for (const v of g.valueSets) out[`ValueSet-${v.id}.json`] = JSON.stringify(v) + "\n";
  out["index.json"] = JSON.stringify({ ...g.index, residualRules: RESIDUAL }, null, 1) + "\n";
  out["summaries.json"] = JSON.stringify(summaries(), null, 1) + "\n";
  out["profile-map.json"] = JSON.stringify(g.profileMap, null, 1) + "\n";
  return out;
}
export const GENERATED_DIR = `${import.meta.dir}/generated`;

if (import.meta.main && Bun.argv.includes("--write")) {
  const files = await outputs();
  const { rmSync, mkdirSync } = await import("node:fs");
  rmSync(GENERATED_DIR, { recursive: true, force: true });
  mkdirSync(GENERATED_DIR, { recursive: true });
  for (const [p, text] of Object.entries(files)) await Bun.write(`${GENERATED_DIR}/${p}`, text);
  console.log(`wrote ${Object.keys(files).length} files, ${(Object.values(files).reduce((n, t) => n + t.length, 0) / 1024).toFixed(0)} KB, to generated/`);
} else if (import.meta.main) {
  const out = Bun.argv.includes("--out") ? Bun.argv[Bun.argv.indexOf("--out") + 1] : null;
  const g = await generate({ snapshot: Bun.argv.includes("--snapshot") });
  // --flat: Type-id.json in one directory, the layout the HL7 validator loads as an IG (../hl7-validate/run.ts PROJECT_PROFILES)
  const flat = Bun.argv.includes("--flat");
  const at = (type: string, id: string) => (flat ? `${type}-${id}.json` : `${type}/${id}.json`);
  let total = 0;
  const files: [string, string][] = [
    ...g.structureDefinitions.map((sd) => [at("StructureDefinition", sd.id), JSON.stringify(sd)] as [string, string]),
    ...g.valueSets.map((v) => [at("ValueSet", v.id), JSON.stringify(v)] as [string, string]),
    ["index.json", JSON.stringify(g.index, null, 1)],
    ["profile-map.json", JSON.stringify(g.profileMap, null, 1)],
  ];
  for (const [p, text] of files) { total += text.length; if (out) await Bun.write(`${out}/${p}`, text); }
  for (const sd of g.structureDefinitions) console.log(`${sd.id.padEnd(40)} ${sd.differential.element.length} differential${sd.snapshot ? `, ${sd.snapshot.element.length} snapshot` : ""} elements`);
  console.log(`${g.structureDefinitions.length} profiles, ${g.valueSets.length} value sets, ${(total / 1024).toFixed(0)} KB${out ? ` written to ${out}` : ""}`);
}
