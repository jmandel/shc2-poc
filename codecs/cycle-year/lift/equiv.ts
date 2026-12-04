/**
 * equiv.ts — when two Bundles say the same thing.
 *
 *   equivalentBundles(a, b) → { equal, bundle, onlyInA, onlyInB }
 *
 * The profiles (../profiles) are the contract. Two Bundles are equivalent when they differ
 * only by what the profiles allow (CONFORMANT) or by a spelling change (SPELLING): the same
 * content written another way, which the lifter reports as a named change that loses nothing.
 * Everything else is content, and a difference in it is a loss. The canonical form below
 * applies exactly these two lists, and does not call the lifter, so a test that lifts b and
 * compares through it checks the lifter against an independent statement of the rules.
 */
import { PROFILE_URL, profileNameOf } from "../to-bundle.ts";
import { OBS, R4_VITAL_SIGN_CODES, RESERVED_SERIES_CODES, SYS, VITAL_SIGNS, WELL_KNOWN_SYSTEMS, BUILTIN_CONCEPTS, conceptKey, addDays } from "../model.ts";

type Json = any;

/** Differences the profiles allow: nothing to report. */
export const CONFORMANT = [
  { id: "C1", text: "Entry order, JSON key order and whitespace; trailing decimal zeros (JSON numbers)." },
  { id: "C2", text: "Any distinct fullUrl and Resource.id, and a reference that R4 resolves inside the Bundle to the right entry: the entry's exact fullUrl (urn:uuid, absolute URL, resource:N), a relative Type/id against the referring entry's RESTful fullUrl base, or #id for a contained resource. Addressing, not content." },
  { id: "C3", text: "Bundle.meta.tag SUBSETTED (v3-ObservationValue) with or without its display." },
  { id: "C4", text: "meta.profile naming the resource's own profile of this project (https://joshuamandel.com/shc2-poc/StructureDefinition/cycle-year-<name>, as to-bundle.ts profileNameOf names it; cycle-year-bundle on the Bundle), once." },
  { id: "C5", text: "A display identical to the one the decoder writes (the fixed displays of built-in Observation codes and of the vital-signs category; a concept's label)." },
] as const;
/** The same content written another way: a named change that loses nothing (the card is not flagged; strict mode refuses). */
export const SPELLING = [
  { id: "S1", reason: "time-spelling", text: "Z for +00:00, and zero fractional seconds." },
  { id: "S2", reason: "unit-converted", text: "A quantity in another UCUM unit that converts exactly (h, s, d to min; L, cL, dL, cm3 to mL; m, mm to cm; [ft_i] to [in_i]; mg, kg, [lb_av], [oz_av] by mass; a fraction 1 to %; {beats}/min, /s, /h to /min; kg.m-2 to kg/m2; cm[Hg] to mm[Hg])." },
  { id: "S3", reason: "unit-assumed", text: "A Quantity with only a unit string that is a UCUM code, for the same Quantity with system and code." },
  { id: "S4", reason: "period-to-day", text: "A one-day Period of dates for that day, on a per-day fact." },
  { id: "S5", reason: "value-as-quantity", text: "valueInteger for a valueQuantity with unit 1." },
  { id: "S6", reason: "contained-patient", text: "A Patient contained in a fact versus an entry of its own." },
  { id: "S7", reason: "subject-added / patient-added", text: "A fact without a subject when the Bundle has one Patient; no Patient at all versus the identity-free Patient." },
  { id: "S8", reason: "category-added / fixed-display-added", text: "The vital-signs category absent on BBT or a vital-sign code; a fixed display absent." },
  { id: "S10", reason: "wrapped", text: "A single resource versus a collection Bundle holding only it." },
  { id: "S11", reason: "window-from-facts", text: "No tracking-window Observation versus one whose period is the span of the dated facts." },
  { id: "S12", reason: "state-merged", text: "A state over days (contraception, pregnancy, lactation, or a coded Period) as daily facts or as Periods that overlap or touch, versus their union." },
  { id: "S13", reason: "label-added", text: "A concept's label on some of its codings versus on all of them." },
  { id: "S14", reason: "medication-inlined / medication-resource", text: "medicationReference to a Medication that has only a code, versus that code." },
  { id: "S15", reason: "layer0-added / device-attributed / asserter-added", text: "Additions the card makes without losing anything: the bleeding fact a flow fact implies; the card's one source Device on a fact that named none; the person as asserter of a Condition that named none." },
  { id: "S16", reason: "reference-spelling", text: "A reference R4 does not resolve in a Bundle but that names exactly one entry by type and id: a relative Type/id from an entry without a RESTful base (urn:uuid, resource:N), a version-specific Type/id/_history/n, or an absolute URL that is no entry's fullUrl." },
] as const;

const INTERVAL_CODES = new Set([OBS.contraception, OBS.pregnancy, OBS.lactation].map((c) => conceptKey(c.system, c.code)));
const WINDOW = conceptKey(OBS.window.system, OBS.window.code);
const BODY_TEMP = conceptKey(OBS.bbt.system, OBS.bbt.code);
const BLEEDING = conceptKey(OBS.bleeding.system, OBS.bleeding.code);
const FLOW = conceptKey(OBS.flow.system, OBS.flow.code);
const VITAL = conceptKey(VITAL_SIGNS.system, VITAL_SIGNS.code);
const FIXED = new Map(Object.values(OBS).filter((c: any) => c.display).map((c: any) => [conceptKey(c.system, c.code), c.display as string]));
const SUBSETTED_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
/** S2: exact conversions to a base unit. */
const TO_BASE: Record<string, [string, number, number]> = {
  h: ["min", 60, 1], s: ["min", 1, 60], d: ["min", 1440, 1], min: ["min", 1, 1],
  L: ["mL", 1000, 1], l: ["mL", 1000, 1], cL: ["mL", 10, 1], dL: ["mL", 100, 1], cm3: ["mL", 1, 1], mL: ["mL", 1, 1],
  "/min": ["/min", 1, 1], "{beats}/min": ["/min", 1, 1], "{beat}/min": ["/min", 1, 1], "{breaths}/min": ["/min", 1, 1], "{breath}/min": ["/min", 1, 1], "1/min": ["/min", 1, 1], "/s": ["/min", 60, 1], "/h": ["/min", 1, 60],
  "%": ["%", 1, 1], "1": ["%", 100, 1],
  cm: ["cm", 1, 1], m: ["cm", 100, 1], mm: ["cm", 1, 10], "[in_i]": ["[in_i]", 1, 1], "[ft_i]": ["[in_i]", 12, 1],
  g: ["g", 1, 1], kg: ["g", 1000, 1], mg: ["g", 1, 1000], "[lb_av]": ["g", 453.59237, 1], "[oz_av]": ["g", 28.349523125, 1],
  "kg/m2": ["kg/m2", 1, 1], "kg.m-2": ["kg/m2", 1, 1], "mm[Hg]": ["mm[Hg]", 1, 1], "cm[Hg]": ["mm[Hg]", 10, 1],
};
const DATE_KEYS = /^(effectiveDateTime|effectiveInstant|performedDateTime|onsetDateTime|start|end|birthDate)$/;

interface R { r: Json; key: string; parentKey?: string; fullUrl?: string }

/** The canonical form of a Bundle under CONFORMANT and SPELLING: sorted canonical JSON strings, one per fact (repeats kept) and one per distinct Patient, Device or Medication, plus the Bundle's own remaining elements. */
export function canonicalBundle(input: Json): { bundle: string; entries: string[] } {
  const bundle = input?.resourceType === "Bundle" ? input : { resourceType: "Bundle", type: "collection", entry: [{ resource: input }] }; // S10
  // S6: hoist contained resources (a contained Patient becomes an entry; other contained resources stay content of their container)
  const list: R[] = [];
  (bundle.entry ?? []).forEach((e: Json, i: number) => {
    if (!e?.resource) return;
    const top: R = { r: e.resource, key: String(i), fullUrl: e.fullUrl };
    const extras = Object.fromEntries(Object.entries(e).filter(([k]) => !["resource", "fullUrl"].includes(k)));
    if (Object.keys(extras).length) top.r = { ...top.r, __entry: extras };
    list.push(top);
    (e.resource.contained ?? []).forEach((c: Json) => list.push({ r: c, key: `${i}#${c.id}`, parentKey: String(i) }));
  });
  // C2: resolution
  // (the same rules as lift.ts Resolver: C2 forms first, then S16 by a type and id that one entry has)
  const byUrl = new Map<string, R>(), byTypeId = new Map<string, R | null>(), contained = new Map<string, R>(), byKey = new Map<string, R>();
  for (const x of list) {
    if (x.parentKey) { contained.set(x.key, x); continue; }
    byKey.set(x.key, x);
    if (x.fullUrl) byUrl.set(x.fullUrl, x);
    if (x.r.id) { const k = `${x.r.resourceType}/${x.r.id}`; byTypeId.set(k, byTypeId.has(k) ? null : x); }
  }
  const resolve = (ref: string, from: R): R | null => {
    if (ref.startsWith("#")) return contained.get(`${from.parentKey ?? from.key}${ref}`) ?? null;
    const hit = byUrl.get(ref);
    if (hit) return hit;
    if (/^[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/.test(ref)) {
      const topUrl = from.parentKey ? byKey.get(from.parentKey)?.fullUrl : from.fullUrl;
      const base = /^(https?:\/\/.+\/)[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/.exec(topUrl ?? "")?.[1];
      const restful = base ? byUrl.get(base + ref) : undefined;
      if (restful) return restful;
    }
    const m = /(?:^|\/)([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/.exec(ref);
    return m ? byTypeId.get(`${m[1]}/${m[2]}`) ?? null : null;
  };
  // S14: a Medication that has only a code (and addressing) is its code
  const onlyCode = (r: Json) => r?.resourceType === "Medication" && r.code && Object.keys(r).every((k) => ["resourceType", "id", "code"].includes(k) || (k === "meta" && ownMetaOnly(r.meta, profileNameOf(r))));
  const inlined = new Set<R>();
  for (const x of list) {
    const ref = x.r?.resourceType === "MedicationStatement" ? x.r.medicationReference : null;
    const t = ref && typeof ref.reference === "string" && Object.keys(ref).length === 1 ? resolve(ref.reference, x) : null;
    if (t && onlyCode(t.r)) inlined.add(t);
  }

  const canonValue = (v: Json, key: string, from: R): Json => {
    if (Array.isArray(v)) return v.map((x) => canonValue(x, key, from));
    if (!v || typeof v !== "object") {
      if (typeof v === "string" && DATE_KEYS.test(key)) return v.replace(/Z$/, "+00:00").replace(/(T\d{2}:\d{2}:\d{2})\.0+(?=[+-]|$)/, "$1"); // S1
      return v;
    }
    if (typeof v.reference === "string") { // C2: the target, the rest of the Reference stays content
      const t = resolve(v.reference, from);
      const rest = Object.fromEntries(Object.entries(v).filter(([k]) => k !== "reference").map(([k, x]) => [k, canonValue(x, k, from)]));
      return t ? { "→": t, ...rest } : { reference: v.reference, ...rest };
    }
    if (typeof v.system === "string" && typeof v.code === "string" && !("value" in v)) { // a Coding: one concept key (the system as written: HTTP://SNOMED.INFO/SCT is another system, E7), everything else stays
      const out: Json = { key: conceptKey(v.system, v.code) };
      for (const [k, x] of Object.entries(v)) if (k !== "system" && k !== "code") out[k] = canonValue(x, k, from);
      return out;
    }
    if ("value" in v && typeof v.value === "number" && (v.system === SYS.ucum || (v.system == null && v.code == null && typeof v.unit === "string"))) { // a Quantity (S2, S3)
      const code = v.code ?? v.unit;
      const base = TO_BASE[code];
      const out: Json = Object.fromEntries(Object.entries(v).filter(([k]) => !["unit", "value", "code", "system"].includes(k)).map(([k, x]) => [k, canonValue(x, k, from)]));
      if (v.unit != null && v.unit !== code) out.unit = v.unit; // unit text other than the code is content
      out.code = base ? base[0] : code;
      out.value = base ? Math.round(((v.value * base[1]) / base[2]) * 1e9) / 1e9 : v.value;
      return out;
    }
    const out: Json = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === "id" && from.r === v) continue; // C2: Resource.id only (element ids are content)
      if (k === "contained" && from.r === v) { const rest = (x as Json[]).filter((c) => c?.resourceType !== "Patient" && !(onlyCode(c) && inlined.has(contained.get(`${from.key}#${c.id}`)!))); if (rest.length) out.contained = rest.map((c) => canonValue(c, k, from)); continue; }
      if (k === "meta" && from.r === v) { const m = canonMeta(x, profileNameOf(v)); if (m) out.meta = canonValue(m, k, from); continue; } // C4
      if (k === "medicationReference" && from.r === v) {
        const t = typeof (x as Json)?.reference === "string" ? resolve((x as Json).reference, from) : null;
        if (t && inlined.has(t)) { out.medicationCodeableConcept = canonValue(t.r.code, "medicationCodeableConcept", from); continue; } // S14
      }
      if (k === "valueInteger" && from.r?.resourceType === "Observation") { out.valueQuantity = { code: "%", value: (x as number) * 100 }; continue; } // S5 (as 1, then S2)
      out[k] = canonValue(x, k, from);
    }
    return out;
  };
  const items = list.map((x) => ({ x, c: canonValue(x.r, x.r.resourceType, x) }));
  for (const i of items) if (i.x.parentKey && i.c.resourceType === "Patient") i.x.parentKey = undefined; // S6
  const kept = items.filter((i) => !(i.x.parentKey && (i.c.resourceType !== "Patient")) && !inlined.has(i.x));
  const isFact = (c: Json) => ["Observation", "MedicationStatement", "Procedure", "Condition"].includes(c.resourceType);
  const codeKey = (c: Json) => (c.code?.coding?.length === 1 ? c.code.coding[0].key : null);
  // S7: one person
  const patients = kept.filter((i) => i.c.resourceType === "Patient");
  const distinct = [...new Map(patients.map((p) => [JSON.stringify(sortKeys(p.c)), p])).values()];
  if (!patients.length) kept.push({ x: { r: { resourceType: "Patient" }, key: "patient-added" }, c: { resourceType: "Patient" } });
  const person = kept.find((i) => i.c.resourceType === "Patient")!;
  if (distinct.length <= 1) for (const i of kept) if (isFact(i.c) && !i.c.subject) i.c.subject = { "→": person.x };
  // S15: the card's one Device on facts that named none; the person as asserter
  const devices = new Set(kept.filter((i) => i.c.resourceType === "Observation" && i.c.device?.["→"]).map((i) => i.c.device["→"]));
  if (devices.size === 1) { const d = [...devices][0]; for (const i of kept) if (i.c.resourceType === "Observation" && !i.c.device) i.c.device = { "→": d }; }
  for (const i of kept) if (i.c.resourceType === "Condition" && !i.c.asserter && i.c.subject) i.c.asserter = { ...i.c.subject };
  // S8: the vital-signs category and fixed displays
  for (const i of kept) {
    const c = i.c;
    if (c.resourceType !== "Observation") continue;
    const k = codeKey(c);
    if (k && FIXED.has(k) && c.code.coding[0].display == null) c.code.coding[0].display = FIXED.get(k);
    if (k && (k === BODY_TEMP || R4_VITAL_SIGN_CODES.has(k))) {
      if (!c.category) c.category = [{ coding: [{ key: VITAL, display: VITAL_SIGNS.display }] }];
      else if (c.category.length === 1 && c.category[0].coding?.length === 1 && c.category[0].coding[0].key === VITAL && c.category[0].coding[0].display == null) c.category[0].coding[0].display = VITAL_SIGNS.display;
    }
  }
  // S13: a concept's label on every coding of it
  const labels = new Map<string, Set<string>>();
  const codings = (v: Json, f: (c: Json) => void) => { if (Array.isArray(v)) v.forEach((x) => codings(x, f)); else if (v && typeof v === "object") { if (typeof v.key === "string") f(v); for (const x of Object.values(v)) codings(x, f); } };
  const eligible = (k: string) => !BUILTIN_CONCEPTS.has(k) && !WELL_KNOWN_SYSTEMS.includes(k.includes("|") ? k.slice(0, k.indexOf("|")) : SYS.sct);
  for (const i of kept) codings(i.c, (c) => { if (eligible(c.key) && typeof c.display === "string") labels.set(c.key, (labels.get(c.key) ?? new Set()).add(c.display)); });
  for (const i of kept) codings(i.c, (c) => { const l = labels.get(c.key); if (eligible(c.key) && c.display == null && l?.size === 1) c.display = [...l][0]; });
  // references: a Patient or Device by its rank among its type's canonical forms, anything else by its canonical content
  const stable = (v: Json): string => JSON.stringify(sortKeys(v));
  const rankOf = new Map<R, string>();
  for (const type of ["Patient", "Device", "Medication"]) {
    const of = kept.filter((i) => i.c.resourceType === type).map((i) => ({ i, s: stable(i.c) }));
    const uniq = [...new Set(of.map((o) => o.s))].sort();
    for (const o of of) rankOf.set(o.i.x, `${type}#${uniq.indexOf(o.s)}`);
  }
  const contentOf = new Map(kept.map((i) => [i.x, i.c]));
  const deref = (v: Json, depth = 0): Json => {
    if (Array.isArray(v)) return v.map((x) => deref(x, depth));
    if (!v || typeof v !== "object") return v;
    if (v["→"] && typeof v["→"] === "object" && "r" in v["→"]) {
      const t = v["→"], rest = Object.fromEntries(Object.entries(v).filter(([k]) => k !== "→").map(([k, x]) => [k, deref(x, depth)]));
      return { "→": rankOf.get(t) ?? (depth < 2 ? deref(contentOf.get(t) ?? { resourceType: t.r.resourceType }, depth + 1) : t.r.resourceType), ...rest };
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deref(x, depth)]));
  };
  let cs: Json[] = kept.map((i) => deref(i.c));
  // S15: the bleeding fact a flow fact implies. At one day and time the facts are a multiset (MAPPING.md): each
  // flow-none fact needs a false bleeding fact and each flow level a true one; a flow fact with none left gets its own.
  const NONE = conceptKey(SYS.proposed, "flow-none");
  const bleedAt = new Map<string, { f: number; t: number }>();
  for (const c of cs) if (c.resourceType === "Observation" && codeKey(c) === BLEEDING && typeof c.effectiveDateTime === "string") {
    const n = bleedAt.get(c.effectiveDateTime) ?? { f: 0, t: 0 }; if (c.valueBoolean === true) n.t++; else if (c.valueBoolean === false) n.f++; bleedAt.set(c.effectiveDateTime, n);
  }
  for (const c of [...cs]) if (c.resourceType === "Observation" && codeKey(c) === FLOW && typeof c.effectiveDateTime === "string") {
    const none = c.valueCodeableConcept?.coding?.[0]?.key === NONE;
    const n = bleedAt.get(c.effectiveDateTime) ?? { f: 0, t: 0 };
    bleedAt.set(c.effectiveDateTime, n);
    if (none ? n.f > 0 : n.t > 0) { if (none) n.f--; else n.t--; continue; }
    const { valueCodeableConcept, code, ...rest } = c;
    cs.push({ ...rest, code: { coding: [{ key: BLEEDING, display: FIXED.get(BLEEDING) }] }, valueBoolean: !none });
  }
  // S4: a one-day Period of dates on a per-day fact is that day
  const dateOnly = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
  for (const c of cs) {
    for (const [p, d] of [["effectivePeriod", "effectiveDateTime"], ["performedPeriod", "performedDateTime"]] as const) {
      const per = c[p];
      if (per && dateOnly(per.start) && per.start === per.end && Object.keys(per).length === 2 && !(c.resourceType === "Observation" && (INTERVAL_CODES.has(codeKey(c)) || codeKey(c) === WINDOW || c.component || (c.valueCodeableConcept && !RESERVED_SERIES_CODES.has(codeKey(c)))))) { c[d] = per.start; delete c[p]; }
    }
  }
  // S12: states over days
  for (const c of cs) if (c.resourceType === "Observation" && INTERVAL_CODES.has(codeKey(c)) && dateOnly(c.effectiveDateTime)) {
    c.effectivePeriod = { start: c.effectiveDateTime, end: c.effectiveDateTime }; delete c.effectiveDateTime;
  }
  const isState = (c: Json) => c.resourceType === "Observation" && c.effectivePeriod && dateOnly(c.effectivePeriod.start) && dateOnly(c.effectivePeriod.end)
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
  // S11: a window equal to the span of the dated facts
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
  // C1: a multiset of facts (two identical facts are two); the Patient, Device and Medications once each
  const entries = [...new Set(cs.filter((c) => !isFact(c)).map(stable)), ...cs.filter(isFact).map(stable)].sort();
  const b: Json = Object.fromEntries(Object.entries(bundle).filter(([k]) => k !== "entry"));
  if (b.meta) { const m = canonMeta(b.meta, "bundle"); if (m) b.meta = m; else delete b.meta; }
  return { bundle: JSON.stringify(sortKeys(b)), entries };
}

/** meta without the claim of the resource's own profile, or the Bundle's (C4), and with SUBSETTED as one flag (C3); null when nothing is left. */
function canonMeta(meta: Json, name: string | null): Json | null {
  const out: Json = { ...meta };
  if (Array.isArray(out.profile) && name != null) {
    const own = PROFILE_URL(name);
    out.profile = out.profile.filter((u: unknown, i: number, l: unknown[]) => !(u === own && l.indexOf(u) === i));
    if (!out.profile.length) delete out.profile;
  }
  if (Array.isArray(out.tag)) out.tag = out.tag.map((t: Json) => (t?.system === SUBSETTED_SYSTEM && t?.code === "SUBSETTED" && Object.keys(t).every((k) => ["system", "code", "display"].includes(k)) && (t.display == null || t.display === "subsetted") ? { system: t.system, code: t.code } : t));
  return Object.keys(out).length ? out : null;
}
const ownMetaOnly = (meta: Json, name: string | null) => canonMeta(meta, name) == null;

/** Equal modulo CONFORMANT and SPELLING; on a difference, the canonical entries found on one side only. */
export function equivalentBundles(a: Json, b: Json): { equal: boolean; bundle: [string, string] | null; onlyInA: string[]; onlyInB: string[] } {
  const ca = canonicalBundle(a), cb = canonicalBundle(b);
  // multiset difference: a fact twice on one side and once on the other is a difference
  const minus = (x: string[], y: string[]) => { const n = new Map<string, number>(); for (const k of y) n.set(k, (n.get(k) ?? 0) + 1); return x.filter((k) => { const c = n.get(k) ?? 0; if (c) { n.set(k, c - 1); return false; } return true; }); };
  const onlyInA = minus(ca.entries, cb.entries), onlyInB = minus(cb.entries, ca.entries);
  const bundle: [string, string] | null = ca.bundle === cb.bundle ? null : [ca.bundle, cb.bundle];
  return { equal: !onlyInA.length && !onlyInB.length && !bundle, bundle, onlyInA, onlyInB };
}

function sortKeys(v: Json): Json {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (!v || typeof v !== "object") return v;
  if (v["→"] && typeof v["→"] === "object" && "r" in v["→"]) return { ...Object.fromEntries(Object.keys(v).filter((k) => k !== "→").sort().map((k) => [k, sortKeys(v[k])])), "→": v["→"].r.resourceType };
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
}
