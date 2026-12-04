/**
 * equiv.ts — when two Bundles say the same thing, for the purposes of the lifter.
 *
 *   equivalentBundles(a, b) → { equal, onlyInA, onlyInB }
 *
 * EQUIVALENCES is the complete, written list of differences between a Bundle b and
 * toBundle(lift(b).model) that are declared not to matter. Anything else that differs is
 * a named change or an exclusion in the lift report. The canonical form below applies
 * exactly this list and nothing more; it does not call the lifter (so a test that lifts b
 * and compares through it checks the lifter against an independent statement of the rules).
 */
import { OBS, R4_VITAL_SIGN_CODES, SYS, VITAL_SIGNS, WELL_KNOWN_SYSTEMS, conceptKey, addDays } from "../model.ts";

type Json = any;

/** The equivalence list. LIFT.md repeats it with the reasons. */
export const EQUIVALENCES = [
  { id: "E1", text: "Entry order, JSON key order and whitespace." },
  { id: "E2", text: "Resource ids and fullUrls, and how a reference is spelled (fullUrl, relative Type/id, absolute URL, urn:uuid, _history, #id for a contained resource), as long as it resolves to the same resource." },
  { id: "E3", text: "A Patient contained in a fact versus a separate entry." },
  { id: "E4", text: "meta.versionId, meta.lastUpdated, meta.profile, meta.source; Bundle.id, Bundle.total, entry.search; narrative with text.status generated." },
  { id: "E5", text: "A fact without a subject in a Bundle about one person versus the same fact with subject = that person; an identity-free Patient ({resourceType, id \"0\"}) versus no Patient." },
  { id: "E6", text: "Coding.display, Coding.version and Coding.userSelected on concepts from the well-known terminologies (SNOMED CT, LOINC, RxNorm, UCUM, the guide's cycle system, the cycle-year system, ATC, ICD-10-CM, NDC): receivers look the display up. This includes the displays the guide fixes on Observation.code." },
  { id: "E7", text: "SNOMED CT written as http://snomed.info/sct with the code, whatever the case of the scheme (one concept key)." },
  { id: "E8", text: "Quantity.unit (the human-readable unit) when system is UCUM and code is given; the same quantity in another UCUM unit that converts exactly (h, s, d to min; L, cL, dL, cm3 to mL; m, mm to cm; [ft_i] to [in_i]; mg, kg, [lb_av], [oz_av] by mass; a fraction 1 to %; {beats}/min, /s, /h to /min; kg.m-2 to kg/m2; cm[Hg] to mm[Hg]); decimal trailing zeros (36.50 = 36.5)." },
  { id: "E9", text: "The same instant spelled differently: Z and +00:00, and fractional seconds that are zero." },
  { id: "E10", text: "The vital-signs category on a body-temperature (LOINC 8310-5) Observation and on an Observation with an R4 vital-sign code, which R4 requires and toBundle always writes." },
  { id: "E11", text: "The tracking-window Observation when its period equals the span of the Bundle's dated facts (no window in b means the window is that span)." },
  { id: "E12", text: "For a state over days (an Observation with a coded value and a Period of dates, or a contraception / pregnancy / lactation Observation): a date d and the Period [d, d]; and facts with the same state whose periods overlap or touch versus their union. (The lifter merges overlaps, and touching spans when one is a single-day fact, so lift(toBundle(m)) = m holds exactly.)" },
  { id: "E13", text: "An exact duplicate: the same resource content twice." },
  { id: "E14", text: "A single resource versus a collection Bundle holding only it." },
  { id: "E15", text: "The Bundle's SUBSETTED tag (v3-ObservationValue) with or without its display, and in any position among the Bundle's tags." },
] as const;

const SCT_RE = /^https?:\/\/snomed\.info\/sct$/i;
const INTERVAL_CODES = new Set([OBS.contraception, OBS.pregnancy, OBS.lactation].map((c) => conceptKey(c.system, c.code)));
const WINDOW = conceptKey(OBS.window.system, OBS.window.code);
const BODY_TEMP = conceptKey(OBS.bbt.system, OBS.bbt.code);
/** E8: exact conversions to a base unit. */
const TO_BASE: Record<string, [string, number, number]> = {
  h: ["min", 60, 1], s: ["min", 1, 60], d: ["min", 1440, 1], min: ["min", 1, 1],
  L: ["mL", 1000, 1], l: ["mL", 1000, 1], cL: ["mL", 10, 1], dL: ["mL", 100, 1], cm3: ["mL", 1, 1], mL: ["mL", 1, 1],
  "/min": ["/min", 1, 1], "{beats}/min": ["/min", 1, 1], "{beat}/min": ["/min", 1, 1], "{breaths}/min": ["/min", 1, 1], "{breath}/min": ["/min", 1, 1], "1/min": ["/min", 1, 1], "/s": ["/min", 60, 1], "/h": ["/min", 1, 60],
  "%": ["%", 1, 1], "1": ["%", 100, 1],
  cm: ["cm", 1, 1], m: ["cm", 100, 1], mm: ["cm", 1, 10], "[in_i]": ["[in_i]", 1, 1], "[ft_i]": ["[in_i]", 12, 1],
  g: ["g", 1, 1], kg: ["g", 1000, 1], mg: ["g", 1, 1000], "[lb_av]": ["g", 453.59237, 1], "[oz_av]": ["g", 28.349523125, 1],
  "kg/m2": ["kg/m2", 1, 1], "kg.m-2": ["kg/m2", 1, 1], "mm[Hg]": ["mm[Hg]", 1, 1], "cm[Hg]": ["mm[Hg]", 10, 1],
};

interface R { r: Json; key: string; parentKey?: string; fullUrl?: string }

/** The canonical form of a Bundle under EQUIVALENCES: sorted canonical JSON strings, one per distinct resource, plus the Bundle's own remaining elements. */
export function canonicalBundle(input: Json): { bundle: string; entries: string[] } {
  const bundle = input?.resourceType === "Bundle" ? input : { resourceType: "Bundle", type: "collection", entry: [{ resource: input }] }; // E14
  // E3: hoist contained resources
  const list: R[] = [];
  (bundle.entry ?? []).forEach((e: Json, i: number) => {
    if (!e?.resource) return;
    const top: R = { r: e.resource, key: String(i), fullUrl: e.fullUrl };
    const extras = Object.fromEntries(Object.entries(e).filter(([k]) => !["resource", "fullUrl", "search"].includes(k)));
    if (Object.keys(extras).length) top.r = { ...top.r, __entry: extras };
    list.push(top);
    (e.resource.contained ?? []).forEach((c: Json) => list.push({ r: c, key: `${i}#${c.id}`, parentKey: String(i) }));
  });
  // E2: resolution
  const byUrl = new Map<string, R>(), byTypeId = new Map<string, R>(), contained = new Map<string, R>();
  for (const x of list) {
    if (x.parentKey) { contained.set(x.key, x); continue; }
    if (x.fullUrl) byUrl.set(x.fullUrl, x);
    if (x.r.id) byTypeId.set(`${x.r.resourceType}/${x.r.id}`, x);
  }
  const resolve = (ref: string, from: R): R | null => {
    if (ref.startsWith("#")) return contained.get(`${from.parentKey ?? from.key}${ref}`) ?? null;
    const hit = byUrl.get(ref);
    if (hit) return hit;
    const m = /(?:^|\/)([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/.exec(ref);
    return m ? byTypeId.get(`${m[1]}/${m[2]}`) ?? null : null;
  };

  // canonical content of a resource, with references replaced by a placeholder for now
  const canonValue = (v: Json, path: string, from: R): Json => {
    if (Array.isArray(v)) return v.map((x) => canonValue(x, path, from));
    if (!v || typeof v !== "object") {
      if (typeof v === "string" && /(DateTime|Instant|\.start|\.end|performed|onset|effective)/.test(path)) return v.replace(/Z$/, "+00:00").replace(/(T\d{2}:\d{2}:\d{2})\.0+(?=[+-]|$)/, "$1"); // E9
      return v;
    }
    if (typeof v.reference === "string") { const t = resolve(v.reference, from); return t ? { "→": t } : { reference: v.reference.replace(/\/_history\/[^/]+$/, "") }; }
    if (typeof v.system === "string" && typeof v.code === "string" && !("value" in v)) { // a Coding
      const system = SCT_RE.test(v.system) ? SYS.sct : v.system; // E7
      const out: Json = { key: conceptKey(system, v.code) };
      if (!WELL_KNOWN_SYSTEMS.includes(system)) for (const k of ["display", "version", "userSelected"]) if (v[k] != null) out[k] = v[k]; // E6
      for (const [k, x] of Object.entries(v)) if (!["system", "code", "display", "version", "userSelected"].includes(k)) out[k] = canonValue(x, `${path}.${k}`, from);
      return out;
    }
    if ("value" in v && typeof v.value === "number" && v.system === SYS.ucum && typeof v.code === "string") { // a Quantity (E8)
      const base = TO_BASE[v.code];
      const out: Json = Object.fromEntries(Object.entries(v).filter(([k]) => !["unit", "value", "code", "system"].includes(k)));
      out.code = base ? base[0] : v.code;
      out.value = base ? Math.round(((v.value * base[1]) / base[2]) * 1e9) / 1e9 : v.value;
      return out;
    }
    const out: Json = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === "id" || k === "contained") continue;
      if (k === "meta") { const m = Object.fromEntries(Object.entries(x as Json).filter(([kk]) => !["versionId", "lastUpdated", "profile", "source"].includes(kk))); if (Object.keys(m).length) out.meta = canonValue(m, `${path}.meta`, from); continue; } // E4
      if (k === "text" && (x as Json)?.status === "generated") continue; // E4
      out[k] = canonValue(x, `${path}.${k}`, from);
    }
    return out;
  };
  const items = list.map((x) => ({ x, c: canonValue(x.r, x.r.resourceType, x) }));
  const isFact = (c: Json) => ["Observation", "MedicationStatement", "Procedure", "Condition"].includes(c.resourceType);
  // E5: one person
  const patients = items.filter((i) => i.c.resourceType === "Patient");
  const distinct = [...new Map(patients.map((p) => [JSON.stringify(sortKeys(p.c)), p])).values()];
  const emptyPatient = (c: Json) => Object.keys(c).every((k) => k === "resourceType");
  if (distinct.length === 1) for (const i of items) if (isFact(i.c) && !i.c.subject) i.c.subject = { "→": distinct[0].x };
  for (const i of items) if (isFact(i.c) && i.c.subject?.["→"] && emptyPatient(items.find((p) => p.x === i.c.subject["→"])?.c ?? {})) delete i.c.subject;
  for (const p of patients) if (distinct.length === 1 && emptyPatient(p.c)) items.splice(items.indexOf(p), 1);
  // references: a Patient or Device by its rank among its type's canonical forms, anything else by its canonical content
  const stable = (v: Json): string => JSON.stringify(sortKeys(v, (r) => `${r.r.resourceType}`));
  const rankOf = new Map<R, string>();
  for (const type of ["Patient", "Device", "Medication"]) {
    const of = items.filter((i) => i.c.resourceType === type).map((i) => ({ i, s: stable(i.c) }));
    const uniq = [...new Set(of.map((o) => o.s))].sort();
    for (const o of of) rankOf.set(o.i.x, `${type}#${uniq.indexOf(o.s)}`);
  }
  const contentOf = new Map(items.map((i) => [i.x, i.c]));
  const deref = (v: Json, depth = 0): Json => {
    if (Array.isArray(v)) return v.map((x) => deref(x, depth));
    if (!v || typeof v !== "object") return v;
    if (v["→"]) return { "→": rankOf.get(v["→"]) ?? (depth < 2 ? deref(contentOf.get(v["→"]) ?? { resourceType: v["→"].r.resourceType }, depth + 1) : v["→"].r.resourceType) };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deref(x, depth)]));
  };
  let cs: Json[] = items.map((i) => deref(i.c));
  // E10
  for (const c of cs) if (c.resourceType === "Observation" && c.code?.coding?.length === 1 && (c.code.coding[0].key === BODY_TEMP || R4_VITAL_SIGN_CODES.has(c.code.coding[0].key)) && c.category?.length === 1
    && c.category[0].coding?.length === 1 && c.category[0].coding[0].key === conceptKey(VITAL_SIGNS.system, VITAL_SIGNS.code) && Object.keys(c.category[0]).length === 1) delete c.category;
  // E12: states over days
  const codeKey = (c: Json) => (c.code?.coding?.length === 1 ? c.code.coding[0].key : null);
  for (const c of cs) if (c.resourceType === "Observation" && INTERVAL_CODES.has(codeKey(c)) && typeof c.effectiveDateTime === "string" && c.effectiveDateTime.length === 10) {
    c.effectivePeriod = { start: c.effectiveDateTime, end: c.effectiveDateTime }; delete c.effectiveDateTime;
  }
  const isState = (c: Json) => c.resourceType === "Observation" && c.effectivePeriod && /^\d{4}-\d{2}-\d{2}$/.test(c.effectivePeriod.start ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(c.effectivePeriod.end ?? "")
    && codeKey(c) !== WINDOW && (c.valueCodeableConcept || c.component);
  const groups = new Map<string, Json[]>();
  for (const c of cs.filter(isState)) { const { effectivePeriod, ...rest } = c; const k = stable(rest); groups.set(k, [...(groups.get(k) ?? []), c]); }
  const merged: Json[] = [];
  for (const g of groups.values()) {
    const spans = g.map((c) => ({ s: c.effectivePeriod.start as string, e: c.effectivePeriod.end as string })).sort((a, b) => (a.s < b.s ? -1 : 1));
    const out: { s: string; e: string }[] = [];
    for (const x of spans) { const last = out[out.length - 1]; if (last && x.s <= addDays(last.e, 1)) { if (x.e > last.e) last.e = x.e; } else out.push({ ...x }); }
    for (const x of out) merged.push({ ...g[0], effectivePeriod: { start: x.s, end: x.e } });
  }
  cs = [...cs.filter((c) => !isState(c)), ...merged];
  // E11: a window equal to the span of the dated facts
  const dates: string[] = [];
  for (const c of cs) {
    if (!isFact(c) || codeKey(c) === WINDOW || c.resourceType === "Condition" || c.resourceType === "Procedure") continue;
    const d = c.effectiveDateTime ?? c.effectiveInstant;
    if (typeof d === "string") dates.push(d.slice(0, 10));
    if (c.effectivePeriod?.start) dates.push(String(c.effectivePeriod.start).slice(0, 10));
    if (c.effectivePeriod?.end) dates.push(String(c.effectivePeriod.end).slice(0, 10));
  }
  dates.sort();
  cs = cs.filter((c) => !(c.resourceType === "Observation" && codeKey(c) === WINDOW && dates.length && c.effectivePeriod?.start === dates[0] && c.effectivePeriod?.end === dates[dates.length - 1]
    && Object.keys(c).every((k) => ["resourceType", "status", "code", "subject", "effectivePeriod", "device"].includes(k))));
  // E1, E13
  const entries = [...new Set(cs.map(stable))].sort();
  const b: Json = Object.fromEntries(Object.entries(bundle).filter(([k]) => !["entry", "id", "total"].includes(k)));
  if (b.meta) {
    b.meta = Object.fromEntries(Object.entries(b.meta).filter(([k]) => !["versionId", "lastUpdated", "profile", "source"].includes(k)));
    if (Array.isArray(b.meta.tag)) { // E15
      const sub = (t: Json) => t?.system === "http://terminology.hl7.org/CodeSystem/v3-ObservationValue" && t?.code === "SUBSETTED";
      const rest = b.meta.tag.filter((t: Json) => !sub(t));
      if (rest.length !== b.meta.tag.length) b.subsetted = true;
      if (rest.length) b.meta.tag = rest; else delete b.meta.tag;
    }
    if (!Object.keys(b.meta).length) delete b.meta;
  }
  return { bundle: JSON.stringify(sortKeys(b)), entries };
}

/** Equal modulo EQUIVALENCES; on a difference, the canonical entries found on one side only. */
export function equivalentBundles(a: Json, b: Json): { equal: boolean; bundle: [string, string] | null; onlyInA: string[]; onlyInB: string[] } {
  const ca = canonicalBundle(a), cb = canonicalBundle(b);
  const sb = new Set(cb.entries), sa = new Set(ca.entries);
  const onlyInA = ca.entries.filter((x) => !sb.has(x)), onlyInB = cb.entries.filter((x) => !sa.has(x));
  const bundle: [string, string] | null = ca.bundle === cb.bundle ? null : [ca.bundle, cb.bundle];
  return { equal: !onlyInA.length && !onlyInB.length && !bundle, bundle, onlyInA, onlyInB };
}

function sortKeys(v: Json, refName?: (r: R) => string): Json {
  if (Array.isArray(v)) return v.map((x) => sortKeys(x, refName));
  if (!v || typeof v !== "object") return v;
  if (v["→"] && typeof v["→"] === "object" && "r" in v["→"]) return { "→": refName ? refName(v["→"]) : "?" };
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k], refName)]));
}
