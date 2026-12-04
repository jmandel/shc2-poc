/**
 * variants.ts — reshaped and degraded copies of a canonical Bundle, for the lifter tests.
 *
 * Each variant says what the lifter should make of it:
 *   same      conformant: every resource exact, the same model, equivalent (CONFORMANT in equiv.ts)
 *   spelling  the same content written another way: the same model, named changes that lose
 *             nothing (SPELLING in equiv.ts), equivalent, not reduced, refused by strict mode
 *   changed   the same model, but the report names a loss, and the Bundles are not equivalent
 *   blocked   refused until `allow` is given; then the same model
 * All inputs are synthetic; app code systems use the reserved .invalid TLD.
 */
import { OBS, SYS, conceptKey, dayEntries, normalize, perDaySeries, tempDayEntries, type CycleLog } from "../model.ts";
import { rng } from "../sample.ts";
import type { AllowGroup } from "./lift.ts";
import { PROFILE_URL, fromBundle, profileNameOf } from "../to-bundle.ts";

type Json = any;
export interface Variant {
  name: string;
  expect: "same" | "spelling" | "changed" | "blocked";
  allow?: AllowGroup[];
  reasons?: string[];
  make: (b: Json, seed: number) => Json | null;
  /** The model the lift should give, from the original's and the variant Bundle; default: the original. Its `reduced` is set by `reduced`. */
  model?: (m: CycleLog, variant: Json) => CycleLog;
  /** Whether the lift loses information, so the lifted card is reduced; default: false for "same" and "spelling", true otherwise. */
  reduced?: boolean;
}

const clone = <T>(x: T): T => structuredClone(x);
const facts = (b: Json) => b.entry.map((e: Json) => e.resource).filter((r: Json) => ["Observation", "MedicationStatement", "Procedure", "Condition"].includes(r.resourceType));
const obsCode = (r: Json) => (r.code?.coding?.[0] ? conceptKey(r.code.coding[0].system, r.code.coding[0].code) : "");
const is = (r: Json, c: { system: string; code: string }) => obsCode(r) === conceptKey(c.system, c.code);
const perDay = (r: Json) => r.resourceType === "Observation" && typeof r.effectiveDateTime === "string";
const dateOnly = (r: Json) => typeof r.effectiveDateTime === "string" && r.effectiveDateTime.length === 10;
/** The model with time `t` on every entry of the given series (built-in names or custom codes), and on every answer. */
function withTimes(m: CycleLog, keys: (k: string) => boolean, t: string, answers = true): CycleLog {
  const out: any = structuredClone(normalize(m));
  const timedMap = (map: Record<string, any> | null | undefined, set: boolean) => {
    if (!map) return map;
    const res: Record<string, any> = {};
    for (const [d, x] of Object.entries(map)) {
      const es = dayEntries(x, set);
      if (es.length) res[d] = es.map((e) => ({ value: e.value, time: t }));
    }
    return res;
  };
  const timedTemp = (map: Record<string, any> | null | undefined) => {
    if (!map) return map;
    const res: Record<string, any> = {};
    for (const [d, x] of Object.entries(map)) {
      const es = tempDayEntries(x);
      if (es.length) res[d] = es.map((e) => ({ value: e.value, time: t, ...(e.excluded ? { excluded: true, ...(e.excludeReason ? { excludeReason: e.excludeReason } : {}) } : {}) }));
    }
    return res;
  };
  for (const sr of perDaySeries(out)) {
    if (!keys(sr.name)) continue;
    if (sr.name === "bbt" || sr.name === "skinTemp") { if (out[sr.name]) out[sr.name].values = timedTemp(out[sr.name].values); }
    else if (out[sr.name] !== undefined && !sr.name.includes("|") && !/^\d+$/.test(sr.name)) out[sr.name] = timedMap(out[sr.name], sr.set);
    else { const c = out.custom.find((x: any) => x.code === sr.name); c.values = timedMap(c.values, sr.set); }
  }
  if (answers) out.answers = out.answers.map((a: any) => ({ ...a, time: t }));
  return normalize(out);
}
const hasTimes = (b: Json) => b.entry.some((e: Json) => typeof e.resource.effectiveDateTime === "string" && e.resource.effectiveDateTime.length > 10);
/** Every reference in a resource tree. */
function eachRef(v: Json, f: (o: Json) => void) {
  if (Array.isArray(v)) return v.forEach((x) => eachRef(x, f));
  if (!v || typeof v !== "object") return;
  if (typeof v.reference === "string") f(v);
  for (const x of Object.values(v)) eachRef(x, f);
}
const INTERVAL = [OBS.contraception, OBS.pregnancy, OBS.lactation];
const LOINC = "http://loinc.org";
const isLoinc = (r: Json, code: string) => r?.resourceType === "Observation" && r.code?.coding?.some((c: Json) => c.system === LOINC && c.code === code);

export const VARIANTS: Variant[] = [
  { name: "shuffled entries", expect: "same", make: (b, seed) => {
    const x = clone(b), r = rng(seed);
    for (let i = x.entry.length - 1; i > 0; i--) { const j = r.int(0, i); [x.entry[i], x.entry[j]] = [x.entry[j], x.entry[i]]; }
    return x;
  } },
  { name: "urn:uuid fullUrls and ids", expect: "same", make: (b) => {
    const x = clone(b), map = new Map<string, string>();
    x.entry.forEach((e: Json, i: number) => { const u = `urn:uuid:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`; map.set(e.fullUrl, u); e.fullUrl = u; e.resource.id = `r${i}`; });
    for (const e of x.entry) eachRef(e.resource, (o) => { o.reference = map.get(o.reference) ?? o.reference; });
    return x;
  } },
  { name: "RESTful fullUrls, relative references, each resource's own profile claimed", expect: "same", make: (b) => {
    const x = clone(b), map = new Map<string, string>();
    x.entry.forEach((e: Json, i: number) => {
      const id = `x-${i}`; e.resource.id = id; const rel = `${e.resource.resourceType}/${id}`;
      map.set(e.fullUrl, rel); e.fullUrl = `https://fhir.app.invalid/r4/${rel}`;
      const own = profileNameOf(e.resource);
      if (own) e.resource.meta = { profile: [PROFILE_URL(own)] };
    });
    for (const e of x.entry) eachRef(e.resource, (o) => { o.reference = map.get(o.reference) ?? o.reference; });
    return x;
  } },
  { name: "RESTful fullUrls, version-specific references (_history), each resource's own profile claimed", expect: "spelling", reasons: ["reference-spelling"], make: (b) => {
    const x = clone(b), map = new Map<string, string>();
    x.entry.forEach((e: Json, i: number) => {
      const id = `x-${i}`; e.resource.id = id; const rel = `${e.resource.resourceType}/${id}`;
      map.set(e.fullUrl, rel); e.fullUrl = `https://fhir.app.invalid/r4/${rel}`;
      const own = profileNameOf(e.resource);
      if (own) e.resource.meta = { profile: [PROFILE_URL(own)] };
    });
    for (const e of x.entry) eachRef(e.resource, (o) => { o.reference = `${map.get(o.reference) ?? o.reference}/_history/1`; });
    return x;
  } },
  { name: "a sibling profile of this project claimed", expect: "changed", reasons: ["element-dropped"], make: (b) => {
    const x = clone(b);
    const e = x.entry.find((y: Json) => y.resource.resourceType === "Observation");
    e.resource.meta = { profile: [PROFILE_URL(profileNameOf(e.resource) === "bbt" ? "pain" : "bbt")] };
    return x;
  } },
  { name: "meta bookkeeping, generated narrative, Bundle id and identifier", expect: "changed", reasons: ["element-dropped", "bundle-element"], make: (b) => {
    const x = clone(b);
    x.entry.forEach((e: Json, i: number) => {
      e.resource.meta = { versionId: "3", lastUpdated: "2026-01-01T00:00:00Z" };
      if (i % 3 === 0) e.resource.text = { status: "generated", div: '<div xmlns="http://www.w3.org/1999/xhtml">generated</div>' };
    });
    x.id = "export-1"; x.identifier = { system: "https://app.invalid/export", value: "1" };
    return x;
  } },
  { name: "Bundle.timestamp with zero fractional seconds or Z", expect: "spelling", reasons: ["time-spelling"], make: (b) => {
    if (typeof b.timestamp !== "string") return null;
    const x = clone(b);
    x.timestamp = x.timestamp.endsWith("+00:00")
      ? x.timestamp.replace(/\+00:00$/, ".000Z")
      : x.timestamp.replace(/(T\d{2}:\d{2}:\d{2})([+-]\d{2}:\d{2})$/, "$1.000$2");
    return x;
  } },
  { name: "Patient contained in every fact", expect: "spelling", make: (b) => {
    const x = clone(b);
    const pat = x.entry[0].resource;
    x.entry = x.entry.slice(1);
    for (const e of x.entry) if (e.resource.subject) { e.resource.contained = [{ ...clone(pat), id: "p" }]; eachRef(e.resource, (o) => { if (o.reference === "resource:0") o.reference = "#p"; }); }
    return x;
  } },
  { name: "no subject on any fact", expect: "spelling", make: (b) => {
    const x = clone(b);
    for (const e of x.entry) { delete e.resource.subject; if (e.resource.asserter) delete e.resource.asserter; }
    return x.entry.some((e: Json) => e.resource.resourceType === "Condition") ? null : x; // Condition.asserter is a named change
  } },
  { name: "fixed displays left out", expect: "spelling", reasons: ["fixed-display-added"], make: (b) => {
    const x = clone(b);
    let n = 0;
    const fixed = new Set(Object.values(OBS).filter((o: any) => o.display).map((o: any) => conceptKey(o.system, o.code)));
    for (const r of facts(x)) for (const c of r.code?.coding ?? []) if (c.display && fixed.has(conceptKey(c.system, c.code))) { delete c.display; n++; }
    return n ? x : null;
  } },
  { name: "the app's own displays on standard codes, userSelected, unit text", expect: "changed", reasons: ["element-dropped"], make: (b) => {
    const x = clone(b);
    for (const r of facts(x)) {
      for (const c of r.code?.coding ?? []) if (c.system !== SYS.proposed && !/invalid/.test(c.system)) { if (c.display) delete c.display; else if (c.system === SYS.sct || c.system === SYS.loinc) c.display = "Looked up"; }
      for (const c of r.valueCodeableConcept?.coding ?? []) if (c.system === SYS.sct || c.system === SYS.loinc) { c.display = "Looked up"; c.userSelected = true; }
      if (r.valueQuantity) r.valueQuantity.unit = `${r.valueQuantity.code} (as shown)`;
    }
    return x;
  } },
  { name: "sleep in hours, volume in L where exact", expect: "spelling", make: (b) => {
    const x = clone(b);
    let n = 0;
    for (const r of facts(x)) {
      if (is(r, OBS.sleep) && r.valueQuantity.value % 15 === 0) { r.valueQuantity = { value: r.valueQuantity.value / 60, unit: "h", system: SYS.ucum, code: "h" }; n++; }
      if (is(r, OBS.volume) && r.valueQuantity.value % 10 === 0) { r.valueQuantity = { value: r.valueQuantity.value / 1000, unit: "L", system: SYS.ucum, code: "L" }; n++; }
    }
    return n ? x : null;
  } },
  { name: "contraception, pregnancy, lactation as daily facts", expect: "spelling", make: (b) => {
    const x = clone(b);
    const out: Json[] = [];
    let n = 0;
    for (const e of x.entry) {
      const r = e.resource;
      if (r.resourceType === "Observation" && INTERVAL.some((c) => is(r, c)) && r.effectivePeriod) {
        n++;
        const s = Date.parse(r.effectivePeriod.start), en = Date.parse(r.effectivePeriod.end);
        for (let t = s, k = 0; t <= en; t += 86400000, k++) {
          const { effectivePeriod, ...rest } = r;
          out.push({ fullUrl: `${e.fullUrl}-${k}`, resource: { ...clone(rest), effectiveDateTime: new Date(t).toISOString().slice(0, 10) } });
        }
      } else out.push(e);
    }
    x.entry = out;
    return n ? x : null;
  } },
  { name: "states split into overlapping periods", expect: "spelling", reasons: ["state-merged"], make: (b) => {
    const x = clone(b);
    const add: Json[] = [];
    for (const e of x.entry) {
      const r = e.resource;
      if (r.resourceType === "Observation" && r.effectivePeriod && r.valueCodeableConcept && !r.component && r.effectivePeriod.start < r.effectivePeriod.end) {
        const mid = new Date(Date.parse(r.effectivePeriod.start) + 86400000).toISOString().slice(0, 10);
        add.push({ fullUrl: `${e.fullUrl}-b`, resource: { ...clone(r), effectivePeriod: { start: r.effectivePeriod.start, end: mid } } });
        r.effectivePeriod.start = mid;
      }
    }
    x.entry.push(...add);
    return add.length ? x : null;
  } },
  { name: "facts repeated (two identical facts are two entries)", expect: "same", model: (_m, v) => fromBundle(v), make: (b) => {
    const x = clone(b);
    const flow = conceptKey(OBS.flow.system, OBS.flow.code);
    const facts = x.entry.filter((e: Json) => perDay(e.resource) && conceptKey(e.resource.code?.coding?.[0]?.system ?? "", e.resource.code?.coding?.[0]?.code ?? "") !== flow).slice(0, 5);
    for (const e of facts) x.entry.push({ fullUrl: `${e.fullUrl}-again`, resource: clone(e.resource) });
    return facts.length ? x : null;
  } },
  // ---- changes that keep the model ----
  { name: "times of day on per-day facts", expect: "same", make: (b) => {
    if (hasTimes(b)) return null;
    const x = clone(b);
    for (const r of facts(x)) if (perDay(r) && dateOnly(r) && !INTERVAL.some((c) => is(r, c))) r.effectiveDateTime += "T08:30:00+02:00";
    for (const r of facts(x)) if (r.resourceType === "MedicationStatement") r.effectiveDateTime += "T08:30:00+02:00";
    return x;
  }, model: (m) => withTimes(m, () => true, "08:30+02:00") },
  { name: "times with fractional seconds on the flow facts", expect: "changed", reasons: ["time-fraction"], make: (b) => {
    if (hasTimes(b)) return null;
    const x = clone(b);
    let n = 0;
    for (const r of facts(x)) if (dateOnly(r) && (is(r, OBS.bleeding) || is(r, OBS.flow))) { r.effectiveDateTime += is(r, OBS.flow) ? "T07:45:12.5-05:00" : "T07:45:12-05:00"; if (is(r, OBS.flow)) n++; }
    return n ? x : null;
  }, model: (m, v) => {
    // the flow fact's fraction of a second is dropped (time-fraction); it then has the bleeding fact's time, so the day keeps it
    void v;
    return withTimes(m, (k) => k === "bleeding", "07:45:12-05:00", false);
  } },
  { name: "extensions and other elements on facts", expect: "changed", reasons: ["extension-dropped", "element-dropped"], make: (b) => {
    const x = clone(b);
    facts(x).forEach((r: Json, i: number) => {
      if (i % 4 === 0) r.extension = [{ url: "https://app.invalid/ext/entry-source", valueString: "manual" }];
      if (i % 4 === 1 && r.resourceType === "Observation") { r.issued = "2026-12-01T10:00:00Z"; r.note = [{ text: "felt off" }]; }
    });
    return x;
  } },
  { name: "alternate codings beside the carried one", expect: "changed", reasons: ["coding-dropped"], make: (b) => {
    const x = clone(b);
    for (const r of facts(x)) for (const cc of [r.valueCodeableConcept, r.medicationCodeableConcept]) if (cc?.coding) cc.coding.push({ system: "https://app.invalid/cs", code: "alt-" + cc.coding[0].code.replace(/[^A-Za-z0-9-]/g, ""), display: "Alternate" });
    return x;
  } },
  { name: "unrelated resources and performers", expect: "changed", reasons: ["no-place", "element-dropped"], make: (b) => {
    const x = clone(b);
    x.entry.push({ fullUrl: "urn:uuid:prac-1", resource: { resourceType: "Practitioner", name: [{ family: "Clinician" }] } });
    x.entry.push({ fullUrl: "urn:uuid:enc-1", resource: { resourceType: "Encounter", status: "finished", class: { system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "AMB" } } });
    x.entry.push({ fullUrl: "urn:uuid:org-1", resource: { resourceType: "Organization", name: "Clinic" } });
    for (const r of facts(x).filter((r: Json) => r.resourceType === "Observation").slice(0, 3)) r.performer = [{ reference: "urn:uuid:prac-1" }];
    return x;
  } },
  { name: "flow facts without the bleeding fact", expect: "spelling", reasons: ["layer0-added"], make: (b) => {
    const x = clone(b);
    const flowDays = new Set(facts(x).filter((r: Json) => is(r, OBS.flow)).map((r: Json) => r.effectiveDateTime));
    const before = x.entry.length;
    x.entry = x.entry.filter((e: Json) => !(is(e.resource, OBS.bleeding) && flowDays.has(e.resource.effectiveDateTime)));
    return x.entry.length < before ? x : null;
  } },
  // ---- blocked until allowed; then the same model ----
  { name: "entered-in-error rows", expect: "blocked", allow: ["retracted"], make: (b) => {
    const x = clone(b);
    for (const r of facts(x).filter(perDay).slice(0, 4)) {
      const y = clone(r); y.status = "entered-in-error";
      if (y.valueBoolean != null) y.valueBoolean = !y.valueBoolean;
      x.entry.push({ fullUrl: `urn:uuid:eie-${x.entry.length}`, resource: y });
    }
    return x;
  } },
  { name: "a preliminary and a cancelled fact", expect: "blocked", allow: ["not-final"], make: (b) => {
    const x = clone(b);
    const f = facts(x).find(perDay);
    if (!f) return null;
    x.entry.push({ fullUrl: "urn:uuid:pre", resource: { ...clone(f), status: "preliminary", code: { coding: [{ system: "https://app.invalid/cs", code: "draft-note" }] }, valueBoolean: true, valueCodeableConcept: undefined, valueQuantity: undefined } });
    x.entry.push({ fullUrl: "urn:uuid:can", resource: { ...clone(f), status: "cancelled" } });
    return x;
  } },
  { name: "a fact with dataAbsentReason", expect: "blocked", allow: ["data-absent"], make: (b) => {
    const x = clone(b);
    const f = facts(x).find(perDay);
    if (!f) return null;
    const y = clone(f); delete y.valueBoolean; delete y.valueCodeableConcept; delete y.valueQuantity;
    y.dataAbsentReason = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/data-absent-reason", code: "asked-declined" }] };
    x.entry.push({ fullUrl: "urn:uuid:dar", resource: y });
    return x;
  } },
  { name: "a modifierExtension and a comparator", expect: "blocked", allow: ["modifier", "qualified"], make: (b) => {
    const x = clone(b);
    const f = facts(x).find(perDay);
    if (!f) return null;
    x.entry.push({ fullUrl: "urn:uuid:mx", resource: { ...clone(f), modifierExtension: [{ url: "https://app.invalid/ext/hypothetical", valueBoolean: true }] } });
    x.entry.push({ fullUrl: "urn:uuid:cmp", resource: { ...clone(f), code: { coding: [{ system: "https://app.invalid/cs", code: "level" }] }, valueQuantity: { value: 5, comparator: "<", unit: "mg", system: SYS.ucum, code: "mg" }, valueBoolean: undefined, valueCodeableConcept: undefined } });
    return x;
  } },
  { name: "a second patient with a fact", expect: "blocked", allow: ["other-subject"], make: (b) => {
    const x = clone(b);
    const f = facts(x).find(perDay);
    if (!f) return null;
    x.entry.push({ fullUrl: "urn:uuid:other-patient", resource: { resourceType: "Patient", name: [{ family: "Otherperson" }] } });
    x.entry.push({ fullUrl: "urn:uuid:other-fact", resource: { ...clone(f), subject: { reference: "urn:uuid:other-patient" } } });
    return x;
  } },
  // ---- vital signs: awkward shapes a real export may have ----
  { name: "blood pressure with the diastolic missing on some readings", expect: "same", make: (b) => {
    const x = clone(b);
    const bp = facts(x).filter((r: Json) => isLoinc(r, "85354-9"));
    if (!bp.length) return null;
    bp.forEach((r: Json, i: number) => { if (i % 4 === 0 && r.component.length === 2) r.component = r.component.filter((c: Json) => c.code.coding[0].code !== "8462-4"); });
    return x;
  }, model: (_m, v) => fromBundle(v) },
  { name: "heart rate in {beats}/min and height in m", expect: "spelling", make: (b) => {
    const x = clone(b);
    let n = 0;
    for (const r of facts(x)) if (isLoinc(r, "8867-4") && r.valueQuantity) { r.valueQuantity = { ...r.valueQuantity, unit: "{beats}/min", code: "{beats}/min" }; n++; }
    for (const r of facts(x)) if (isLoinc(r, "8302-2") && r.valueQuantity?.code === "cm") { r.valueQuantity = { value: r.valueQuantity.value / 100, unit: "m", system: SYS.ucum, code: "m" }; n++; }
    return n ? x : null;
  } },
  { name: "a vital-signs panel 85353-1 pointing at the readings", expect: "changed", reasons: ["no-value"], make: (b) => {
    const x = clone(b);
    const members = x.entry.filter((e: Json) => isLoinc(e.resource, "8867-4") || isLoinc(e.resource, "85354-9")).slice(0, 2);
    if (!members.length) return null;
    const vs = { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] };
    x.entry.push({ fullUrl: "urn:uuid:panel", resource: { resourceType: "Observation", status: "final", category: [vs], code: { coding: [{ system: LOINC, code: "85353-1", display: "Vital signs panel" }] },
      subject: members[0].resource.subject, effectiveDateTime: members[0].resource.effectiveDateTime, hasMember: members.map((e: Json) => ({ reference: e.fullUrl })) } });
    return x;
  } },
  { name: "blood pressure with a value of its own, and one in kPa", expect: "changed", reasons: ["value-and-components", "profile-component"], make: (b) => {
    const x = clone(b);
    const bp = facts(x).find((r: Json) => isLoinc(r, "85354-9"));
    if (!bp) return null;
    x.entry.push({ fullUrl: "urn:uuid:bp-value", resource: { ...clone(bp), valueQuantity: { value: 120, unit: "mm[Hg]", system: SYS.ucum, code: "mm[Hg]" } } });
    const kpa = clone(bp);
    kpa.component = kpa.component.map((c: Json) => ({ ...c, valueQuantity: { value: Math.round(c.valueQuantity.value * 13.3322) / 100, unit: "kPa", system: SYS.ucum, code: "kPa" } }));
    x.entry.push({ fullUrl: "urn:uuid:bp-kpa", resource: kpa });
    return x;
  } },
  { name: "a source app with a status and a name with a use", expect: "blocked", allow: ["modifier"], make: (b) => {
    const x = clone(b);
    let n = 0;
    for (const e of x.entry) {
      if (e.resource.resourceType === "Device") { e.resource.status = "active"; n++; }
      if (e.resource.resourceType === "Patient" && e.resource.name?.length) { e.resource.name[0].use = "official"; n++; }
    }
    return n ? x : null;
  }, model: (m, v) => {
    const out = structuredClone(normalize(m));
    if (v.entry.some((e: Json) => e.resource.resourceType === "Device")) out.source = null;
    if (out.patient && v.entry.some((e: Json) => e.resource.name?.[0]?.use)) { const { family, given, ...rest } = out.patient as any; void family; void given; out.patient = Object.keys(rest).length ? rest : null; }
    return normalize(out);
  } },
];
