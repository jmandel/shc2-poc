/**
 * mutate.ts — additions the model cannot carry, generated mechanically from the
 * profiles' snapshots and the R4 definitions, for the two-way agreement test.
 *
 * For a decoder-emitted instance of a profile:
 * - one addition per closed path: every max-0 element whose parent is allowed (the
 *   first closed element on each branch), with a minimal valid R4 value of its type;
 *   a max-0 Meta or Narrative also once per child (the lifter's equivalence list
 *   treats meta.profile and generated narrative differently from the rest);
 * - one replacement per type a choice element's base allows and the profile removed;
 * - each modifier element with each value the profile does not allow: every code of its
 *   R4 binding (statuses, name use, comparator, ...), true and false for booleans.
 * And the same lifter verdicts for any Bundle (liftVerdict).
 */
import { normalize, type CycleYear } from "../model.ts";
import { lift } from "../lift/lift.ts";
import { equivalentBundles } from "../lift/equiv.ts";
import { fromBundle, toBundle } from "../to-bundle.ts";
import { R4_DEFINITIONS, loadR4, type R4 } from "./r4.ts";

type Json = any;
export interface Mutation { profile: string; kind: "closed" | "type" | "modifier" | "value"; path: string; detail: string; apply: (res: Json) => boolean }

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const typeOf = (t: Json) => (t.code.startsWith("http://hl7.org/fhirpath/System.") ? t.code.slice(24) : t.code);

/* ---- R4 code systems, to enumerate modifier values ---- */
let codesCache: Map<string, string[]> | null = null;
async function r4Codes(): Promise<Map<string, string[]>> {
  if (codesCache) return codesCache;
  const bundle = JSON.parse(await Bun.file(`${R4_DEFINITIONS}/valuesets.json`).text());
  const cs = new Map<string, string[]>(), vs = new Map<string, Json>();
  const flat = (cs: Json[]): string[] => cs.flatMap((c) => [c.code, ...flat(c.concept ?? [])]);
  for (const { resource: r } of bundle.entry) {
    if (r.resourceType === "CodeSystem") cs.set(r.url, flat(r.concept ?? []));
    if (r.resourceType === "ValueSet") vs.set(r.url, r);
  }
  const out = new Map<string, string[]>();
  for (const [url, v] of vs) {
    const codes: string[] = [];
    for (const inc of v.compose?.include ?? []) codes.push(...(inc.concept ? inc.concept.map((c: Json) => `${inc.system}|${c.code}`) : (cs.get(inc.system) ?? []).map((c) => `${inc.system}|${c}`)));
    out.set(url, codes);
  }
  codesCache = out;
  return out;
}

/** A minimal valid R4 value of a type (codes from the element's binding when it has one). */
function sample(type: string, el: Json, r4: R4, codes: Map<string, string[]>): Json {
  const bound = (codes.get(String(el?.binding?.valueSet ?? "").split("|")[0]) ?? [])[0];
  switch (type) {
    case "boolean": return true;
    case "integer": case "positiveInt": return 1;
    case "unsignedInt": return 0;
    case "decimal": return 1.5;
    case "code": return bound ? bound.split("|")[1] : "x";
    case "string": case "markdown": return "x";
    case "uri": return "urn:x";
    case "url": return "https://x.invalid/u";
    case "canonical": return "https://x.invalid/c";
    case "id": case "System.String": return "x1";
    case "oid": return "urn:oid:1.2.3";
    case "uuid": return "urn:uuid:00000000-0000-4000-8000-000000000001";
    case "date": case "dateTime": return "2020-01-01";
    case "instant": return "2020-01-01T00:00:00Z";
    case "time": return "10:00:00";
    case "base64Binary": return "AA==";
    case "Coding": return bound ? { system: bound.split("|")[0], code: bound.split("|")[1] } : { system: "urn:x", code: "x" };
    case "CodeableConcept": return bound ? { coding: [{ system: bound.split("|")[0], code: bound.split("|")[1] }] } : { text: "x" };
    case "Identifier": return { value: "x" };
    case "Reference": return { display: "x" };
    case "Period": return { start: "2020-01-01" };
    case "Quantity": case "Age": case "Duration": case "Count": case "Distance": case "SimpleQuantity": case "Money": return { value: 1 };
    case "Range": return { low: { value: 1 } };
    case "Ratio": return { numerator: { value: 1 } };
    case "SampledData": return { origin: { value: 1 }, period: 1, dimensions: 1 };
    case "Annotation": return { text: "x" };
    case "Attachment": return { title: "x" };
    case "HumanName": return { text: "x" };
    case "Address": return { text: "x" };
    case "ContactPoint": return { value: "x" };
    case "Timing": return { event: ["2020-01-01"] };
    case "Meta": return { versionId: "1" };
    case "Narrative": return { status: "generated", div: '<div xmlns="http://www.w3.org/1999/xhtml">x</div>' };
    case "Extension": return { url: "https://x.invalid/ext", valueString: "x" };
    case "Signature": return { type: [{ system: "urn:iso-astm:E1762-95:2013", code: "1.2.840.10065.1.12.1.1" }], when: "2020-01-01T00:00:00Z", who: { display: "x" } };
    case "Dosage": return { text: "x" };
    case "ContactDetail": return { name: "x" };
    case "Resource": return { resourceType: "Basic", id: "c1", code: { text: "x" } };
    default: return null;
  }
}
/** A backbone element with its required children (or, if none, its first own child). */
function backbone(base: Json, r4: R4, codes: Map<string, string[]>, depth = 0): Json {
  const kids = r4.children(base).filter((c) => !/\.(id|extension|modifierExtension)$/.test(c.path));
  const req = kids.filter((c) => c.min >= 1);
  const pick = req.length ? req : kids.slice(0, 1);
  const out: Json = {};
  for (const c of pick) {
    const t = c.types[0];
    const name = c.path.slice(c.path.lastIndexOf(".") + 1).replace("[x]", cap(t ?? ""));
    const v = t === "BackboneElement" ? (depth < 3 ? backbone(c, r4, codes, depth + 1) : {}) : sample(t, c.def, r4, codes);
    out[name] = c.max !== "1" ? [v] : v;
  }
  return out;
}

/** Where an element id lands in a resource (first array item at each step); null when its parent is absent. A primitive's id / extension land in "_key". */
function locate(res: Json, id: string): { obj: Json; key: string } | null {
  const segs = id.split(".").slice(1);
  let node = res;
  for (let i = 0; i < segs.length - 1; i++) {
    const [name, slice] = segs[i].split(":");
    const key = name.endsWith("[x]") ? slice ?? Object.keys(node).find((k) => k.startsWith(name.slice(0, -3)) && /^[A-Z]/.test(k.slice(name.length - 3))) : name;
    if (!key || node?.[key] == null) return null;
    // in an array, the first item that has the next step
    const items: Json[] = Array.isArray(node[key]) ? node[key] : [node[key]];
    const next = i + 1 < segs.length - 1 ? segs[i + 1].split(":") : null;
    const has = (x: Json) => !next || (x && typeof x === "object" && (next[1] ? x[next[1]] != null : next[0].endsWith("[x]") ? Object.keys(x).some((k) => k.startsWith(next[0].slice(0, -3))) : x[next[0]] != null));
    const v = items.find(has) ?? items[0];
    if (v == null) return null;
    if (typeof v !== "object") return i === segs.length - 2 ? { obj: node, key: `_${key}` } : null;
    node = v;
  }
  return { obj: node, key: segs[segs.length - 1] };
}

/** Every mutation for one profile, given its snapshot. */
export async function mutationsFor(sd: Json, valueSet: (url: string) => Json | undefined = () => undefined): Promise<Mutation[]> {
  const r4 = await loadR4(), codes = await r4Codes();
  const byId = new Map<string, Json>(sd.snapshot.element.map((e: Json) => [e.id, e]));
  const out: Mutation[] = [];
  const parentOf = (id: string) => id.slice(0, Math.max(id.lastIndexOf("."), 0));
  const base = (e: Json) => ({ path: e.path, min: e.min, max: e.max, types: (e.type ?? []).map(typeOf), def: e, isModifier: !!e.isModifier });
  for (const e of sd.snapshot.element as Json[]) {
    if (!e.id.includes(".") || e.id.includes(":") && e.id.startsWith("Bundle.entry:")) continue; // the entry slices repeat the base entry
    const parent = byId.get(parentOf(e.id));
    if (!parent || parent.max === "0") continue;
    const name = e.id.slice(e.id.lastIndexOf(".") + 1);
    if (e.max === "0") {
      // the first closed element on its branch: add it
      const types: string[] = (e.type ?? []).map(typeOf);
      const t = types[0];
      const variants: [string, Json][] = [];
      const value = t === "BackboneElement" ? backbone(base(e), r4, codes) : e.contentReference ? { text: "x" } : sample(t, e, r4, codes);
      if (value == null) continue;
      if (t === "Meta") for (const c of ["versionId", "lastUpdated", "source", "profile", "security", "tag"]) variants.push([`${e.id}.${c}`, { [c]: c === "lastUpdated" ? "2020-01-01T00:00:00Z" : c === "profile" ? ["https://x.invalid/StructureDefinition/p"] : c === "security" || c === "tag" ? [{ system: "urn:x", code: "x" }] : c === "source" ? "urn:x" : "1" }]);
      else if (t === "Narrative") for (const st of ["generated", "additional"]) variants.push([`${e.id} (${st})`, { ...value, status: st }]);
      else variants.push([e.id, value]);
      // a modifier: every value of its binding, or both booleans
      if (e.isModifier && !/modifierExtension$|implicitRules$/.test(e.id)) {
        variants.length = 0;
        const bound = codes.get(String(e.binding?.valueSet ?? "").split("|")[0]) ?? [];
        if (t === "boolean") variants.push([`${e.id} = true`, true], [`${e.id} = false`, false]);
        else if (t === "code") for (const c of bound) variants.push([`${e.id} = ${c.split("|")[1]}`, c.split("|")[1]]);
        else if (t === "CodeableConcept") for (const c of bound) variants.push([`${e.id} = ${c.split("|")[1]}`, { coding: [{ system: c.split("|")[0], code: c.split("|")[1] }] }]);
        else variants.push([e.id, value]);
      }
      for (const [detail, v0] of variants) {
        const key = name.endsWith("[x]") ? name.slice(0, -3) + cap(t) : name;
        out.push({
          profile: sd.url, kind: e.isModifier ? "modifier" : "closed", path: e.id, detail,
          apply: (res) => {
            const at = locate(res, `${e.id.split(".").slice(0, -1).join(".")}.${key}`);
            if (!at) return false;
            const v = structuredClone(v0);
            const many = (e.base?.max ?? e.max) !== "1";
            if (at.key.startsWith("_")) {
              // id / extension of a primitive: "_name": { id | extension }
              const holder = at.obj[at.key] ?? {};
              holder[key] = many ? [v] : v;
              at.obj[at.key] = Array.isArray(at.obj[at.key.slice(1)]) ? at.obj[at.key.slice(1)].map(() => holder) : holder;
              return true;
            }
            if (at.obj[at.key] != null) return false;
            at.obj[at.key] = many ? [v] : v;
            return true;
          },
        });
      }
      continue;
    }
    // a choice whose types the profile narrowed: replace the value with each removed type
    if (name.endsWith("[x]") && !e.sliceName) {
      const baseTypes: string[] = (r4.sd.get(e.path.split(".")[0])?.element.find((x: Json) => x.path === e.path)?.type ?? []).map(typeOf);
      const kept = new Set((e.type ?? []).map(typeOf));
      for (const t of baseTypes.filter((x) => !kept.has(x))) {
        const v0 = sample(t, null, r4, codes);
        if (v0 == null) continue;
        out.push({
          profile: sd.url, kind: "type", path: e.id, detail: `${e.id} as ${t}`,
          apply: (res) => {
            const at = locate(res, e.id);
            if (!at) return false;
            const stem = name.slice(0, -3);
            const cur = Object.keys(at.obj).find((k) => k.startsWith(stem) && /^[A-Z]/.test(k.slice(stem.length)));
            if (!cur) return false;
            delete at.obj[cur];
            at.obj[stem + cap(t)] = structuredClone(v0);
            return true;
          },
        });
      }
    }
    // an allowed element with a fixed value (not a modifier): another value of its type
    const fixedKey = Object.keys(e).find((k) => k.startsWith("fixed"));
    if (fixedKey && !e.isModifier && e.max !== "0") {
      const cur = e[fixedKey];
      const other = typeof cur === "boolean" ? !cur : fixedKey === "fixedCanonical" ? "https://x.invalid/StructureDefinition/other" : fixedKey === "fixedUri" ? "urn:x-other" : `${cur}-other`;
      out.push({
        profile: sd.url, kind: "value", path: e.id, detail: `${e.id} other than fixed`,
        apply: (res) => {
          if (/^[A-Za-z]+\.meta\.profile$/.test(e.id)) { res.meta = { ...(res.meta ?? {}), profile: [other] }; return true; } // a claim of another profile
          const at = locate(res, e.id);
          if (!at || at.key.startsWith("_")) return false;
          const many = (e.base?.max ?? e.max) !== "1";
          if (at.obj[at.key] == null) return false;
          at.obj[at.key] = many ? [other] : other;
          return true;
        },
      });
    }
    // meta.profile naming a sibling profile of this project (a claim the profile base allows but this resource does not meet)
    if (/^[A-Za-z]+\.meta\.profile$/.test(e.id) && e.fixedCanonical) {
      const sibling = e.fixedCanonical.endsWith("-pill") ? e.fixedCanonical.replace(/-pill$/, "-bleeding") : e.fixedCanonical.replace(/cycle-year-[a-z0-9-]+$/, "cycle-year-pill");
      out.push({
        profile: sd.url, kind: "value", path: e.id, detail: `${e.id} naming a sibling profile`,
        apply: (res) => { res.meta = { ...(res.meta ?? {}), profile: [sibling] }; return true; },
      });
    }
    // an allowed modifier with a fixed value or a required binding: every other value
    if (e.isModifier && e.max !== "0") {
      const allowedFixed = e.fixedCode ?? e.fixedBoolean;
      const t = typeOf(e.type[0]);
      const r4el = r4.sd.get(e.path.split(".")[0])?.element.find((x: Json) => x.path === e.path);
      const all = codes.get(String(r4el?.binding?.valueSet ?? "").split("|")[0]) ?? [];
      const allowedVs = e.binding?.strength === "required" ? valueSet(e.binding.valueSet) : undefined;
      const allowedCodes = new Set<string>((allowedVs?.compose?.include ?? []).flatMap((i: Json) => i.concept.map((c: Json) => c.code)));
      for (const c of all) {
        const [system, code] = c.split("|");
        if (allowedFixed === code || allowedCodes.has(code)) continue;
        out.push({
          profile: sd.url, kind: "modifier", path: e.id, detail: `${e.id} = ${code}`,
          apply: (res) => {
            const at = locate(res, e.id);
            if (!at || at.obj[at.key] == null && t !== "CodeableConcept") return false;
            at.obj[at.key] = t === "CodeableConcept" ? { coding: [{ system, code }] } : code;
            return true;
          },
        });
      }
    }
  }
  return out;
}

/* ---- the lifter's verdict on a Bundle ---- */
/**
 * exact           strict lift gives the expected model, and the Bundle equals toBundle(model) modulo the equivalence list
 * exact-unlisted  strict lift gives the expected model, but the Bundles differ beyond the equivalence list: the lifter
 *                 dropped something without a note
 * silent-change   strict lift succeeds with another model
 * no-loss-change  the lifter names a change it calls lossless (strict refuses)
 * loss, refused   the lifter reports a loss, or refuses
 */
export type LiftVerdict = "exact" | "exact-unlisted" | "silent-change" | "no-loss-change" | "loss" | "refused";
const same = (a: CycleYear, b: CycleYear) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
export function liftVerdict(bundle: Json, expected: CycleYear): { verdict: LiftVerdict; reasons: string[] } {
  let strict: ReturnType<typeof lift>, loose: ReturnType<typeof lift>;
  try { strict = lift(structuredClone(bundle), { strict: true }); } catch (e) { return { verdict: "refused", reasons: [`threw: ${String(e).slice(0, 80)}`] }; }
  if (strict.ok) {
    if (!same(strict.model!, expected)) return { verdict: "silent-change", reasons: ["strict lift succeeded with a different model"] };
    const eq = equivalentBundles(bundle, toBundle(strict.model!));
    return eq.equal ? { verdict: "exact", reasons: [] } : { verdict: "exact-unlisted", reasons: ["not equivalent to toBundle(lift) under the equivalence list"] };
  }
  try { loose = lift(structuredClone(bundle)); } catch (e) { return { verdict: "refused", reasons: [`threw: ${String(e).slice(0, 80)}`] }; }
  const reasons = Object.keys(loose.report.byReason ?? {});
  if (!loose.ok) return { verdict: "refused", reasons: loose.report.blocked.length ? [...new Set(loose.report.blocked.map((b) => b.reason))] : [String(loose.refusal).slice(0, 80)] };
  if (loose.report.loses) return { verdict: "loss", reasons: Object.keys(loose.report.losing.byReason) };
  return { verdict: "no-loss-change", reasons };
}
/** The model a conformant Bundle states: fromBundle (the exact inverse of toBundle, which accepts any conformant addressing and order), or null when it throws. */
export function decoded(bundle: Json): CycleYear | null {
  try { return fromBundle(structuredClone(bundle)); } catch { return null; }
}
/** Whether fromBundle accepts the Bundle in the order given. */
export function decodesAsGiven(bundle: Json): boolean {
  try { fromBundle(structuredClone(bundle)); return true; } catch { return false; }
}
