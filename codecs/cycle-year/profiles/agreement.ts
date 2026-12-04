/**
 * agreement.ts — the two-way test of "conformant means it fits".
 *
 * Carriers: for every profile, the smallest decoder-emitted Bundle that holds an
 * instance of it (from the 14 personas and random models). Each mutation (mutate.ts)
 * is applied to that instance; the checker must reject the Bundle, and the lifter must
 * report a loss or refuse. A rejected Bundle that the lifter carries exactly, or with
 * a change it calls lossless, is a disagreement; so is a conforming Bundle the lifter
 * does not carry exactly.
 *
 *   bun agreement.ts       prints every disagreement, grouped
 */
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { normalize, type CycleYear } from "../model.ts";
import { checkBundle, type Issue } from "./check.ts";
import { coverageModel, emit, profiles, sources } from "./corpus.ts";
import { decoded, liftVerdict, mutationsFor, type LiftVerdict } from "./mutate.ts";

type Json = any;
export { coverageModel, emit, profiles, sources };
export interface Carrier { profile: string; model: CycleYear; bundle: Json; entry: number; source: string }
export interface Outcome { profile: string; kind: string; detail: string; conforms: boolean; issues: Issue[]; lift: LiftVerdict; reasons: string[]; source: string }
/** For every profile, the smallest Bundle with an instance of it. */
let carriersP: Promise<Map<string, Carrier[]>> | null = null;
export function carriers(): Promise<Map<string, Carrier[]>> { carriersP ??= findCarriers(); return carriersP; }
async function findCarriers(perProfile = 6): Promise<Map<string, Carrier[]>> {
  const { p } = await profiles();
  const out = new Map<string, Carrier[]>();
  for (const s of sources()) {
    const bundle = emit(s.model);
    p.trace = { hits: new Map(), matched: new Map() };
    checkBundle(bundle, p);
    bundle.entry.forEach((e: Json, i: number) => {
      const u = p.trace!.matched.get(e.resource);
      if (!u) return;
      const l = out.get(u) ?? [];
      if (l.some((c) => c.source === s.name)) return;
      l.push({ profile: u, model: s.model, bundle, entry: i, source: s.name });
      l.sort((a, b) => a.bundle.entry.length - b.bundle.entry.length);
      out.set(u, l.slice(0, perProfile));
    });
    p.trace = undefined;
  }
  return out;
}

export async function runMutations(filter?: (profile: string) => boolean): Promise<{ outcomes: Outcome[]; skipped: { profile: string; detail: string }[] }> {
  const { p, g } = await profiles();
  const cs = await carriers();
  const outcomes: Outcome[] = [], skipped: { profile: string; detail: string }[] = [];
  const smallest = [...cs.values()].flat().sort((a, b) => a.bundle.entry.length - b.bundle.entry.length);
  for (const sd of g.structureDefinitions) {
    if (filter && !filter(sd.url)) continue;
    const list = sd.type === "Bundle" ? smallest.slice(0, 1) : cs.get(sd.url) ?? [];
    if (!list.length) { skipped.push({ profile: sd.url, detail: "no decoder instance" }); continue; }
    for (const m of await mutationsFor(sd, (url) => g.valueSets.find((v: Json) => v.url === url))) {
      let done = false;
      for (const c of list) {
        const b = structuredClone(c.bundle);
        if (!m.apply(sd.type === "Bundle" ? b : b.entry[c.entry].resource)) continue;
        const issues = checkBundle(b, p);
        // a Bundle that still conforms states a model of its own (fromBundle); otherwise the original's
        const expected = !issues.length ? decoded(b) : normalize(c.model);
        const v = expected ? liftVerdict(b, expected) : { verdict: "silent-change" as LiftVerdict, reasons: ["conforms, but fromBundle refuses it"] };
        outcomes.push({ profile: sd.id ?? sd.url, kind: m.kind, detail: m.detail, conforms: !issues.length, issues, lift: v.verdict, reasons: v.reasons, source: c.source });
        done = true;
        break;
      }
      if (!done) skipped.push({ profile: sd.url, detail: m.detail });
    }
  }
  return { outcomes, skipped };
}

/** Agreement: conformant ⇔ lifted exactly. */
/**
 * The one predicate (shared with lift/lift.test.ts): a Bundle conforms exactly when it lifts exactly with
 * no note. Anything the lifter reports, a spelling change as much as a loss or a refusal, is non-conformant.
 */
export const agrees = (o: { conforms: boolean; lift: LiftVerdict }) => o.conforms === (o.lift === "exact");

if (import.meta.main && !Bun.argv.includes("--rules") && !Bun.argv.includes("--variants") && !Bun.argv.includes("--pins")) {
  const { outcomes, skipped } = await runMutations();
  const dis = outcomes.filter((o) => !agrees(o));
  console.log(`${outcomes.length} mutations, ${dis.length} disagreements, ${skipped.length} not applicable`);
  const groups = new Map<string, string[]>();
  for (const o of dis) {
    const k = `${o.conforms ? "CONFORMS" : "rejected"} / lift ${o.lift}${o.reasons.length ? ` (${o.reasons.join(", ")})` : ""}`;
    groups.set(k, [...(groups.get(k) ?? []), `${o.profile.replace("cycle-year-", "")}: ${o.detail}`]);
  }
  for (const [k, xs] of groups) { console.log(`\n## ${k}: ${xs.length}`); for (const x of xs) console.log(`  ${x}`); }
}

/* ------------------------------------------------------------------ */
/* Rule-level mutations: values the structure allows but the model's rules do not */
/* ------------------------------------------------------------------ */

import { OBS, SYS, addDays } from "../model.ts";
/** `means`: the canonical Bundle the mutated one says the same as, when the mutation adds something the model holds (a time spelled another way): the lift is compared with its model. */
type Mut = { name: string; needs: (b: Json) => boolean; apply: (b: Json) => void; means?: (b: Json) => Json };
const facts = (b: Json) => b.entry.map((e: Json) => e.resource);
const isCode = (r: Json, c: { system: string; code: string }) => r?.code?.coding?.[0]?.system === c.system && r.code.coding[0].code === c.code;
const first = (b: Json, c: { system: string; code: string }) => facts(b).find((r: Json) => isCode(r, c));
const win = (b: Json) => first(b, OBS.window).effectivePeriod;
const custom = (b: Json, pred: (r: Json) => boolean) => facts(b).find((r: Json) => r.resourceType === "Observation" && r.effectiveDateTime && pred(r) && !Object.values(OBS).some((c) => isCode(r, c)) && !/loinc/.test(r.code.coding[0].system));
const sctSymptom = (b: Json) => facts(b).find((r: Json) => isCode(r, OBS.symptom) && r.valueCodeableConcept.coding[0].system === SYS.sct);
/** A fact whose labelled code (outside the well-known systems) appears on another fact too. */
const labelled = (b: Json) => { const fs = facts(b).filter((r: Json) => r.code?.coding?.[0]?.display && !isCode(r, OBS.bbt) && !Object.values(OBS).some((c) => isCode(r, c))); return fs.find((r: Json) => fs.filter((x: Json) => x.code.coding[0].code === r.code.coding[0].code && x.code.coding[0].system === r.code.coding[0].system).length > 1); };
const untimedBleeding = (b: Json) => facts(b).find((r: Json) => isCode(r, OBS.bleeding) && r.effectiveDateTime.length === 10);
/** Give the first untimed bleeding day's bleeding and flow facts the time suffix `t`. */
const timeBleeding = (b: Json, t: string) => { const d = untimedBleeding(b).effectiveDateTime; for (const x of facts(b)) if ((isCode(x, OBS.flow) || isCode(x, OBS.bleeding)) && x.effectiveDateTime === d) x.effectiveDateTime = d + t; };
const respell = (b: Json, from: string, to: string) => { const c = structuredClone(b); for (const x of facts(c)) if (typeof x.effectiveDateTime === "string" && x.effectiveDateTime.endsWith(from)) x.effectiveDateTime = x.effectiveDateTime.slice(0, -from.length) + to; return c; };
const push = (b: Json, r: Json) => b.entry.push({ fullUrl: `resource:${b.entry.length}`, resource: r });
export const RULE_MUTATIONS: Mut[] = [
  { name: "a second bleeding fact on the same day, with the other value", needs: (b) => !!first(b, OBS.bleeding), apply: (b) => { const r = structuredClone(first(b, OBS.bleeding)); r.valueBoolean = !r.valueBoolean; push(b, r); } },
  { name: "an exact duplicate fact (E13)", needs: (b) => !!first(b, OBS.bleeding), apply: (b) => push(b, structuredClone(first(b, OBS.bleeding))) },
  { name: "a flow fact without its bleeding fact", needs: (b) => !!first(b, OBS.flow), apply: (b) => { const f = first(b, OBS.flow); b.entry = b.entry.filter((e: Json) => !(isCode(e.resource, OBS.bleeding) && e.resource.effectiveDateTime === f.effectiveDateTime)); } },
  { name: "flow-none beside bleeding true", needs: (b) => !!first(b, OBS.bleeding), apply: (b) => { const r = first(b, OBS.bleeding); const f = { ...structuredClone(r), code: { coding: [{ ...OBS.flow }] }, valueBoolean: undefined, valueCodeableConcept: { coding: [{ system: OBS.flow.system, code: "flow-none" }] } }; delete f.valueBoolean; r.valueBoolean = true; b.entry = b.entry.filter((e: Json) => !(isCode(e.resource, OBS.flow) && e.resource.effectiveDateTime === r.effectiveDateTime)); push(b, f); } },
  { name: "a fact the day after the window", needs: (b) => !!first(b, OBS.bleeding), apply: (b) => { const r = structuredClone(first(b, OBS.bleeding)); r.effectiveDateTime = addDays(win(b).end, 1); push(b, r); } },
  { name: "a time of day on a day's bleeding and flow facts", needs: (b) => !!untimedBleeding(b), apply: (b) => { const r = untimedBleeding(b); const d = r.effectiveDateTime; for (const x of facts(b)) if ((isCode(x, OBS.flow) || isCode(x, OBS.bleeding)) && x.effectiveDateTime === d) x.effectiveDateTime = `${d}T08:30:00+02:00`; } },
  { name: "a day's bleeding fact timed, its flow fact not", needs: (b) => !!first(b, OBS.flow), apply: (b) => { const f = first(b, OBS.flow); const r = facts(b).find((x: Json) => isCode(x, OBS.bleeding) && x.effectiveDateTime === f.effectiveDateTime); r.effectiveDateTime = `${f.effectiveDateTime.slice(0, 10)}T09:15:00+01:00`; } },
  { name: "a time without seconds", needs: (b) => !!untimedBleeding(b), apply: (b) => timeBleeding(b, "T08:30+02:00"), means: (b) => respell(b, "T08:30+02:00", "T08:30:00+02:00") },
  { name: "a time in Z (E9)", needs: (b) => !!untimedBleeding(b), apply: (b) => timeBleeding(b, "T08:30:00Z"), means: (b) => respell(b, "T08:30:00Z", "T08:30:00+00:00") },
  { name: "a time on a procedure dated before the window", needs: (b) => facts(b).some((r: Json) => r.resourceType === "Procedure" && r.performedDateTime < win(b).start), apply: (b) => { const r = facts(b).find((r: Json) => r.resourceType === "Procedure" && r.performedDateTime < win(b).start); r.performedDateTime = addDays(win(b).start, -3) + "T10:00:00+00:00"; } },
  { name: "pain 11", needs: (b) => !!first(b, OBS.pain), apply: (b) => { first(b, OBS.pain).valueQuantity.value = 11; } },
  { name: "pain 3.5", needs: (b) => !!first(b, OBS.pain), apply: (b) => { first(b, OBS.pain).valueQuantity.value = 3.5; } },
  { name: "BBT with three decimals", needs: (b) => !!first(b, OBS.bbt), apply: (b) => { const q = first(b, OBS.bbt).valueQuantity; q.value = Math.round(q.value * 100) / 100 + 0.001; } },
  { name: "BBT in K", needs: (b) => !!first(b, OBS.bbt), apply: (b) => { const q = first(b, OBS.bbt).valueQuantity; q.code = q.unit = "K"; q.value = 310.15; } },
  { name: "sleep in hours (E8)", needs: (b) => facts(b).some((r: Json) => isCode(r, OBS.sleep) && r.valueQuantity.value % 60 === 0), apply: (b) => { const r = facts(b).find((r: Json) => isCode(r, OBS.sleep) && r.valueQuantity.value % 60 === 0); r.valueQuantity = { value: r.valueQuantity.value / 60, unit: "h", system: SYS.ucum, code: "h" }; } },
  { name: "a display on a SNOMED CT symptom (E6)", needs: (b) => !!sctSymptom(b), apply: (b) => { sctSymptom(b).valueCodeableConcept.coding[0].display = "Looked up"; } },
  { name: "the fixed display removed from bleeding's code (E6)", needs: (b) => !!first(b, OBS.bleeding), apply: (b) => { delete first(b, OBS.bleeding).code.coding[0].display; } },
  { name: "SNOMED CT system in upper case (E7)", needs: (b) => !!sctSymptom(b), apply: (b) => { sctSymptom(b).valueCodeableConcept.coding[0].system = "HTTP://SNOMED.INFO/SCT"; } },
  { name: "a label on one coding of an app concept but not on another", needs: (b) => !!labelled(b), apply: (b) => { delete labelled(b).code.coding[0].display; } },
  { name: "two different labels for one app concept", needs: (b) => !!labelled(b), apply: (b) => { labelled(b).code.coding[0].display += " (other)"; } },
  { name: "the vital-signs category removed (E10)", needs: (b) => facts(b).some((r: Json) => r.category && !isCode(r, OBS.bbt)), apply: (b) => { delete facts(b).find((r: Json) => r.category && !isCode(r, OBS.bbt)).category; } },
  { name: "a vital-signs category on a non-vital custom fact", needs: (b) => !!custom(b, (r) => !r.category), apply: (b) => { custom(b, (r) => !r.category).category = [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs", display: "Vital Signs" }] }]; } },
  { name: "Observation.device left out with a source Device", needs: (b) => facts(b).some((r: Json) => r.device), apply: (b) => { delete facts(b).find((r: Json) => r.device && !isCode(r, OBS.window)).device; } },
  { name: "urn:uuid fullUrls and references (E2)", needs: () => true, apply: (b) => { const m = new Map<string, string>(); b.entry.forEach((e: Json, i: number) => { const u = `urn:uuid:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`; m.set(e.fullUrl, u); e.fullUrl = u; }); const fix = (v: Json) => { if (Array.isArray(v)) v.forEach(fix); else if (v && typeof v === "object") { if (typeof v.reference === "string") v.reference = m.get(v.reference) ?? v.reference; Object.values(v).forEach(fix); } }; fix(b.entry); } },
  { name: "urn:uuid fullUrls with relative Type/id references (do not resolve in R4)", needs: () => true, apply: (b) => { const m = new Map<string, string>(); b.entry.forEach((e: Json, i: number) => { e.resource.id = `r${i}`; m.set(e.fullUrl, `${e.resource.resourceType}/r${i}`); e.fullUrl = `urn:uuid:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`; }); const fix = (v: Json) => { if (Array.isArray(v)) v.forEach(fix); else if (v && typeof v === "object") { if (typeof v.reference === "string") v.reference = m.get(v.reference) ?? v.reference; Object.values(v).forEach(fix); } }; fix(b.entry); } },
  { name: "RESTful fullUrls with version-specific relative references", needs: () => true, apply: (b) => { const m = new Map<string, string>(); b.entry.forEach((e: Json, i: number) => { e.resource.id = `x${i}`; m.set(e.fullUrl, `${e.resource.resourceType}/x${i}/_history/1`); e.fullUrl = `https://fhir.app.invalid/r4/${e.resource.resourceType}/x${i}`; }); const fix = (v: Json) => { if (Array.isArray(v)) v.forEach(fix); else if (v && typeof v === "object") { if (typeof v.reference === "string") v.reference = m.get(v.reference) ?? v.reference; Object.values(v).forEach(fix); } }; fix(b.entry); } },
  { name: "RESTful fullUrls with relative references", needs: () => true, apply: (b) => { const m = new Map<string, string>(); b.entry.forEach((e: Json, i: number) => { e.resource.id = `x${i}`; m.set(e.fullUrl, `${e.resource.resourceType}/x${i}`); e.fullUrl = `https://fhir.app.invalid/r4/${e.resource.resourceType}/x${i}`; }); const fix = (v: Json) => { if (Array.isArray(v)) v.forEach(fix); else if (v && typeof v === "object") { if (typeof v.reference === "string") v.reference = m.get(v.reference) ?? v.reference; Object.values(v).forEach(fix); } }; fix(b.entry); } },
  { name: "the identity-free Patient without its id (E5)", needs: (b) => b.entry[0].resource.id === "0", apply: (b) => { b.entry[0].resource = { resourceType: "Patient" }; } },
  { name: "the Bundle's SUBSETTED tag without its display (E15)", needs: (b) => !!b.meta, apply: (b) => { delete b.meta.tag[0].display; } },
  { name: "a SUBSETTED tag added", needs: (b) => !b.meta, apply: (b) => { b.meta = { tag: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue", code: "SUBSETTED", display: "subsetted" }] }; } },
  { name: "two flow-none facts with one false bleeding fact at one day and time", needs: (b) => facts(b).some((r: Json) => isCode(r, OBS.flow) && r.valueCodeableConcept.coding[0].code === "flow-none"), apply: (b) => push(b, structuredClone(facts(b).find((r: Json) => isCode(r, OBS.flow) && r.valueCodeableConcept.coding[0].code === "flow-none"))) },
  { name: "two coverage statements of one series that overlap", needs: (b) => facts(b).some((r: Json) => isCode(r, OBS.coverage)), apply: (b) => { const c = structuredClone(facts(b).find((r: Json) => isCode(r, OBS.coverage))); c.valueCodeableConcept.coding[0].code = c.valueCodeableConcept.coding[0].code === "logging-unsure" ? "logging-complete" : "logging-unsure"; push(b, c); } },
  { name: "an interval split into two touching Periods of the same state", needs: (b) => facts(b).some((r: Json) => r.effectivePeriod && r.valueCodeableConcept && !isCode(r, OBS.coverage) && r.effectivePeriod.start < r.effectivePeriod.end), apply: (b) => { const r = facts(b).find((r: Json) => r.effectivePeriod && r.valueCodeableConcept && !isCode(r, OBS.coverage) && r.effectivePeriod.start < r.effectivePeriod.end); const c = structuredClone(r); c.effectivePeriod.start = addDays(r.effectivePeriod.start, 1); r.effectivePeriod.end = r.effectivePeriod.start; push(b, c); } },
  { name: "a second window Observation", needs: () => true, apply: (b) => push(b, structuredClone(first(b, OBS.window))) },
  { name: "the window removed (E11 when it equals the span of the facts)", needs: () => true, apply: (b) => { b.entry = b.entry.filter((e: Json) => !isCode(e.resource, OBS.window)); } },
  { name: "a procedure dated by month overlapping the window", needs: (b) => facts(b).some((r: Json) => r.resourceType === "Procedure"), apply: (b) => { facts(b).find((r: Json) => r.resourceType === "Procedure").performedDateTime = win(b).start.slice(0, 7); } },
  { name: "a medication twice on one day", needs: (b) => facts(b).some((r: Json) => r.resourceType === "MedicationStatement"), apply: (b) => { const r = structuredClone(facts(b).find((r: Json) => r.resourceType === "MedicationStatement")); r.status = r.status === "completed" ? "not-taken" : "completed"; push(b, r); } },
  { name: "a condition onset with a time", needs: (b) => facts(b).some((r: Json) => r.onsetDateTime), apply: (b) => { const r = facts(b).find((r: Json) => r.onsetDateTime); r.onsetDateTime = (r.onsetDateTime.length === 10 ? r.onsetDateTime : "2020-01-01") + "T10:00:00Z"; } },
  { name: "a contraception interval as one-day Period plus daily facts (E12)", needs: (b) => !!first(b, OBS.contraception), apply: (b) => { const r = first(b, OBS.contraception); const d = { ...structuredClone(r), effectiveDateTime: r.effectivePeriod.start }; delete d.effectivePeriod; push(b, d); } },
  { name: "entries in reverse order (E1)", needs: () => true, apply: (b) => { b.entry.reverse(); } },
];

export async function runRuleMutations(): Promise<Outcome[]> {
  const { p } = await profiles();
  const out: Outcome[] = [];
  const srcs = sources(40).map((s) => ({ ...s, bundle: emit(s.model) })).sort((a, b) => a.bundle.entry.length - b.bundle.entry.length);
  for (const m of RULE_MUTATIONS) {
    const s = srcs.find((x) => m.needs(x.bundle));
    if (!s) { out.push({ profile: "-", kind: "rule", detail: m.name, conforms: false, issues: [], lift: "refused", reasons: ["no carrier"], source: "-" }); continue; }
    const b = structuredClone(s.bundle);
    m.apply(b);
    const issues = checkBundle(b, p);
    const expected = !issues.length ? decoded(b) : m.means ? decoded(m.means(b)) : normalize(s.model);
    const v = expected ? liftVerdict(b, expected) : { verdict: "silent-change" as LiftVerdict, reasons: ["conforms, but fromBundle refuses it"] };
    out.push({ profile: "rule", kind: "rule", detail: m.name, conforms: !issues.length, issues, lift: v.verdict, reasons: v.reasons, source: s.name });
  }
  return out;
}
if (import.meta.main && Bun.argv.includes("--rules")) {
  for (const o of await runRuleMutations()) console.log(`${agrees(o) ? "agree   " : "DISAGREE"} conforms=${o.conforms ? "yes" : "no "} lift=${o.lift.padEnd(14)} ${o.detail} [${o.source}] ${o.reasons.join(",")} ${o.issues.slice(0, 2).map((i) => i.rule).join(",")}`);
}

/* ------------------------------------------------------------------ */
/* The lifter's own reshapings (lift/variants.ts)                      */
/* ------------------------------------------------------------------ */

import { VARIANTS } from "../lift/variants.ts";
export interface VariantRow { variant: string; expect: string; bases: number; conforming: number; verdicts: Record<string, number>; rules: Record<string, number>; cases: Outcome[] }
export async function runVariants(): Promise<VariantRow[]> {
  const { p } = await profiles();
  const names = new Set(["near-empty", "minimal", "calendar-only", "vitals-follow-up", "copper-iud"]);
  const bases = [...SAMPLES.filter((s) => names.has(s.name)).map((s) => ({ name: s.name, model: s.model })), ...[3, 7, 11, 19, 23, 42].map((i) => ({ name: `random ${i}`, model: randomModel(i) }))];
  const rows: VariantRow[] = [];
  for (const v of VARIANTS) {
    const row: VariantRow = { variant: v.name, expect: v.expect, bases: 0, conforming: 0, verdicts: {}, rules: {}, cases: [] };
    bases.forEach((base, i) => {
      const orig = emit(base.model);
      const b = v.make(emit(base.model), 1000 + i);
      if (!b || JSON.stringify(b) === JSON.stringify(orig)) return; // the variant changes nothing in this base
      row.bases++;
      const issues = checkBundle(b, p);
      const expected = !issues.length ? decoded(b) : normalize(v.model ? v.model(base.model, b) : base.model);
      const verdict = expected ? liftVerdict(b, expected).verdict : "silent-change";
      if (!issues.length) row.conforming++;
      row.verdicts[verdict] = (row.verdicts[verdict] ?? 0) + 1;
      row.cases.push({ profile: "variant", kind: "variant", detail: `${v.name} [${base.name}]`, conforms: !issues.length, issues, lift: verdict, reasons: [], source: base.name });
      for (const r of new Set(issues.map((x) => x.rule).filter((x) => x !== "slicing"))) row.rules[r] = (row.rules[r] ?? 0) + 1;
    });
    rows.push(row);
  }
  return rows;
}
if (import.meta.main && Bun.argv.includes("--variants")) {
  for (const r of await runVariants()) console.log(`${r.variant} [${r.expect}]: ${r.conforming}/${r.bases} conform; lift ${JSON.stringify(r.verdicts)}; failing ${Object.keys(r.rules).join(", ")}`);
}

/* ------------------------------------------------------------------ */
/* The pinned forms (agreement.test.ts), and printing them             */
/* ------------------------------------------------------------------ */

/** Variants: each (variant, base) where the checker and the lifter disagree; and where the variant's stated expectation ("same" = conformant) differs from the checker. */
export const variantDisagreements = (rows: VariantRow[]): string[] =>
  [...new Set(rows.flatMap((r) => r.cases.filter((o) => !agrees(o)).map((o) => `${o.conforms ? "conforms" : "rejected"} / ${o.lift}: ${r.variant}`)))].sort();
export const variantExpectations = (rows: VariantRow[]): string[] =>
  rows.filter((r) => r.bases && (r.expect === "same") !== (r.conforming === r.bases)).map((r) => `${r.variant}: expect ${r.expect}, ${r.conforming}/${r.bases} conform`).sort();
export const mutationDisagreements = (outcomes: Outcome[]): string[] =>
  [...new Set(outcomes.filter((o) => !agrees(o)).map((o) => `${o.conforms ? "conforms" : "rejected"} / ${o.lift}: ${o.detail.replace(/^[A-Za-z]+\./, "*.").replace(/ = .*/, "")}`))].sort();
export const ruleDisagreements = (os: Outcome[]): string[] =>
  os.filter((o) => !agrees(o)).map((o) => `${o.conforms ? "conforms" : "rejected"} / ${o.lift}: ${o.detail}`).sort();

if (import.meta.main && Bun.argv.includes("--pins")) {
  const rows = await runVariants();
  const { outcomes } = await runMutations();
  const rules = await runRuleMutations();
  console.log(JSON.stringify({ mutations: outcomes.length, rules: rules.length, variantCases: rows.reduce((n, r) => n + r.cases.length, 0),
    KNOWN_VARIANT_DISAGREEMENTS: variantDisagreements(rows), VARIANT_EXPECTATIONS: variantExpectations(rows),
    KNOWN_MUTATION_DISAGREEMENTS: mutationDisagreements(outcomes), KNOWN_RULE_DISAGREEMENTS: ruleDisagreements(rules) }, null, 2));
}
