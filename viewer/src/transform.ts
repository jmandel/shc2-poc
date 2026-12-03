/**
 * transform.ts — FHIR Bundle -> per-day facts (the viewer's view model).
 *
 * Extends the cycle.fhir.me viewers' transform.mjs idea (one record per
 * calendar day; Layer 0 bleeding kept as true / false / not recorded) to every
 * category a cycle-year Bundle can carry. It reads the Bundle only.
 *
 * Nothing is dropped silently:
 *  - Observations with codes this viewer does not know become "other series"
 *    (shown with the Bundle's display, or as an unrecognised code);
 *  - a recognised category with a value outside its scale (an escape code) is
 *    kept in `otherEntries` with its label;
 *  - malformed entries (no date, no value) are kept in `otherEntries` too.
 *
 * Tolerant by design: a Patient and `subject` references may or may not be
 * present. Medications are MedicationStatements and procedures are Procedures; the earlier
 * "History of …" Observation forms (LOINC 8677-7 / 67803-7, SNOMED 1269470004) are still read.
 */
import {
  ENERGY_OF, FLOW_LEVEL, INTERVAL_GROUP_OF_CODE, INTERVAL_OF, MOOD_OF, MUCUS_OF, OBS, OVTEST_OF, PROCEDURE_OF, SEX_OF, TEST_OF,
  key, labelOf, systemName, unknownLabel,
  type IntervalGroup, type Mucus, type OvTest, type Sex, type TestResult,
} from "./vocab.ts";
import { addDays, dayDiff } from "./dates.ts";

export interface MedFact { key: string; label: string; known: boolean; taken: boolean }
export interface DayRec {
  date: string;
  /** Layer 0: true = bleeding, false = explicit no bleeding, null = not recorded. */
  bleeding: boolean | null;
  /** Layer 1 flow: 0 none, 1 spotting, 2 light, 3 moderate, 4 heavy; null = not recorded. */
  flow: number | null;
  pain: number | null;
  /** symptom keys (system|code); labels in ViewModel.labels */
  symptoms: string[];
  bbt: number | null;
  bbtTime: string | null;
  mucus: Mucus | null;
  ovTest: OvTest | null;
  pdgTest: TestResult | null;
  pregTest: TestResult | null;
  sex: Sex | null;
  mood: number | null;
  energy: number | null;
  sleep: number | null;
  /** contraceptive pill log: true taken, false explicitly missed */
  pill: boolean | null;
  meds: MedFact[];
  /** "Label: value" for other-series facts and entries outside the viewer's scales, for the day view */
  other: string[];
  /** number of facts recorded on this day (any category) */
  n: number;
}

export interface Interval { kind: string; group: IntervalGroup; label: string; start: string; end: string; hormonalWithdrawal: boolean }
export interface ProcedureFact { kind: string; label: string; date: string }
export interface OtherEntry { date: string | null; text: string }
/** An Observation code this viewer does not know, with every value recorded under it. */
export interface OtherSeries {
  key: string; label: string; labelled: boolean;
  values: { date: string; kind: "boolean" | "coded" | "quantity" | "other"; text: string; num?: number; bool?: boolean; unit?: string }[];
}

export interface ViewModel {
  window: { start: string; end: string; days: number; declared: boolean };
  /** present: a Patient resource exists; name/birthDate only when the record carries them */
  patient: { present: boolean; name: string | null; birthDate: string | null; gender: string | null; count: number };
  /** facts whose subject is not the record's one Patient (other references, or several Patients) */
  subjectProblems: { count: number; refs: string[] };
  days: DayRec[];
  index: (date: string) => number;
  bbtUnit: string | null;
  intervals: Interval[];
  procedures: ProcedureFact[];
  /** label for every symptom / value key seen: { label, known } (known = in this viewer's table or labelled by the Bundle) */
  labels: Map<string, { label: string; known: boolean }>;
  otherSeries: OtherSeries[];
  otherEntries: OtherEntry[];
  /** inconsistencies the viewer noticed (e.g. "no bleeding" with flow heavy) */
  issues: string[];
  entryCount: number;
}

const dayOf = (s: unknown) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const codings = (cc: any): any[] => (Array.isArray(cc?.coding) ? cc.coding : []);
const numberOf = (r: any): number | null =>
  typeof r.valueQuantity?.value === "number" ? r.valueQuantity.value : typeof r.valueInteger === "number" ? r.valueInteger : null;

/** Label of a CodeableConcept: viewer table, then the Bundle's display/text, then "Unrecognised code …". */
function ccLabel(cc: any): { key: string; label: string; known: boolean } {
  const c = codings(cc)[0];
  if (!c) return { key: "|", label: cc?.text ?? "(no code)", known: !!cc?.text };
  const k = key(c.system, c.code);
  const l = labelOf(c.system, c.code, c.display ?? cc?.text);
  return { key: k, label: l ?? unknownLabel(c.system, c.code), known: !!l };
}
function valueText(r: any): string {
  if (r.valueCodeableConcept) return ccLabel(r.valueCodeableConcept).label;
  if (r.valueQuantity) { const u = r.valueQuantity.unit ?? r.valueQuantity.code ?? ""; return `${r.valueQuantity.value} ${({ Cel: "°C", "[degF]": "°F", "/d": "per day", "/min": "per minute", "{score}": "" } as Record<string, string>)[u] ?? u}`.trim(); }
  if (typeof r.valueBoolean === "boolean") return r.valueBoolean ? "yes" : "no";
  if (r.valueString != null) return `"${r.valueString}"`;
  if (r.valueInteger != null) return String(r.valueInteger);
  return "(no value)";
}

function emptyDay(date: string): DayRec {
  return {
    date, bleeding: null, flow: null, pain: null, symptoms: [], bbt: null, bbtTime: null, mucus: null, ovTest: null, pdgTest: null,
    pregTest: null, sex: null, mood: null, energy: null, sleep: null, pill: null, meds: [], other: [], n: 0,
  };
}

const CODED: Record<string, { name: string; tbl: Map<string, any>; set: (d: DayRec, v: any) => void }> = {
  [OBS.mucus]: { name: "Cervical mucus", tbl: MUCUS_OF, set: (d, v) => (d.mucus = v) },
  [OBS.ovulationTest]: { name: "Ovulation test", tbl: OVTEST_OF, set: (d, v) => (d.ovTest = v) },
  [OBS.pdgTest]: { name: "Progesterone (PdG) test", tbl: TEST_OF, set: (d, v) => (d.pdgTest = v) },
  [OBS.pregnancyTest]: { name: "Pregnancy test", tbl: TEST_OF, set: (d, v) => (d.pregTest = v) },
  [OBS.sex]: { name: "Sexual activity", tbl: SEX_OF, set: (d, v) => (d.sex = v) },
  [OBS.mood]: { name: "Mood", tbl: MOOD_OF, set: (d, v) => (d.mood = v) },
  [OBS.energy]: { name: "Energy", tbl: ENERGY_OF, set: (d, v) => (d.energy = v) },
};

export function transformBundle(bundle: any): ViewModel {
  if (!bundle || bundle.resourceType !== "Bundle") throw new Error('Not a FHIR Bundle (resourceType is not "Bundle").');
  const resources: any[] = (Array.isArray(bundle.entry) ? bundle.entry : []).map((e: any) => e?.resource).filter(Boolean);
  const facts = new Map<string, DayRec>();
  const otherEntries: OtherEntry[] = [];
  const otherSeries = new Map<string, OtherSeries>();
  const issues: string[] = [];
  const intervals: Interval[] = [];
  const procedures: ProcedureFact[] = [];
  const labels = new Map<string, { label: string; known: boolean }>();
  const flowSeen = new Map<string, number>();
  const units = new Map<string, number>(); // bbt unit -> count
  let declared: { start: string; end: string } | null = null;
  const patient = { present: false, name: null as string | null, birthDate: null as string | null, gender: null as string | null, count: 0 };
  // References that name the Patient: its fullUrl and Patient/<id>.
  const patientRefs = new Set<string>();
  for (const e of Array.isArray(bundle.entry) ? bundle.entry : []) if (e?.resource?.resourceType === "Patient") {
    if (e.fullUrl) patientRefs.add(e.fullUrl);
    if (e.resource.id) patientRefs.add(`Patient/${e.resource.id}`);
  }
  const otherRefs = new Map<string, number>();
  let otherSubjects = 0;

  const day = (date: string) => { let d = facts.get(date); if (!d) facts.set(date, (d = emptyDay(date))); d.n++; return d; };
  const other = (date: string | null, text: string) => {
    otherEntries.push({ date, text });
    if (date) day(date).other.push(text);
  };
  const remember = (l: { key: string; label: string; known: boolean }) => { if (!labels.has(l.key)) labels.set(l.key, { label: l.label, known: l.known }); return l.key; };
  const medFact = (cc: any, taken: boolean): MedFact => { const l = ccLabel(cc); remember(l); return { key: l.key, label: l.label, known: l.known, taken }; };

  for (const r of resources) {
    const rt = r.resourceType;
    if (rt === "Patient") {
      patient.count++;
      if (patient.present) continue; // the first Patient is the record's; more are reported below
      patient.present = true;
      const n = Array.isArray(r.name) ? r.name[0] : null;
      const nm = n ? (n.text ?? [...(n.given ?? []), n.family].filter(Boolean).join(" ")) : "";
      patient.name = nm || null;
      patient.birthDate = typeof r.birthDate === "string" ? r.birthDate : null;
      patient.gender = typeof r.gender === "string" ? r.gender : null;
      continue;
    }
    // A subject reference must name the record's Patient (a display-only subject names no one and is fine).
    const ref = r.subject?.reference;
    if (typeof ref === "string" && (!patientRefs.has(ref) || patient.count > 1)) { otherSubjects++; otherRefs.set(ref, (otherRefs.get(ref) ?? 0) + 1); }
    if (rt === "Procedure") {
      const date = dayOf(r.performedDateTime) ?? dayOf(r.performedPeriod?.start);
      const l = ccLabel(r.code);
      const p = PROCEDURE_OF.get(l.key);
      if (r.status && r.status !== "completed") other(date, `Procedure ${l.label} with status "${r.status}"`);
      else if (date) { procedures.push({ kind: p?.kind ?? "other", label: p?.label ?? l.label, date }); day(date); }
      else other(null, `Procedure without a date: ${l.label}`);
      continue;
    }
    if (rt === "MedicationStatement") {
      const date = dayOf(r.effectiveDateTime) ?? dayOf(r.effectivePeriod?.start);
      const ml = ccLabel(r.medicationCodeableConcept);
      if (!date) { other(null, `Medication without a date: ${ml.label}`); continue; }
      if (r.status !== "completed" && r.status !== "not-taken") { other(date, `Medication ${ml.label} with status "${r.status ?? "none"}"`); continue; }
      day(date).meds.push(medFact(r.medicationCodeableConcept, r.status === "completed"));
      continue;
    }
    if (rt !== "Observation") { other(null, `${rt ?? "Resource"} (a resource type this viewer does not show)`); continue; }

    const codeL = ccLabel(r.code);
    const ck = codeL.key;
    if (ck === OBS.window) {
      const s = dayOf(r.effectivePeriod?.start), e = dayOf(r.effectivePeriod?.end);
      if (s && e) declared = { start: s, end: e }; else other(null, "Tracking window without a start and end");
      continue;
    }
    // A state that holds over a span (contraception, pregnancy, breastfeeding, or any other coded span).
    if (r.effectivePeriod?.start || INTERVAL_GROUP_OF_CODE.has(ck)) {
      const s = dayOf(r.effectivePeriod?.start) ?? dayOf(r.effectiveDateTime);
      const e = dayOf(r.effectivePeriod?.end) ?? s;
      const vl = r.valueCodeableConcept ? ccLabel(r.valueCodeableConcept) : null;
      const def = vl ? INTERVAL_OF.get(`${ck}=${vl.key}`) : undefined;
      if (!s || !e) { other(null, `${codeL.label}: ${valueText(r)} without dates`); continue; }
      if (def) intervals.push({ kind: def.kind, group: def.group, label: def.label, start: s, end: e, hormonalWithdrawal: def.hormonalWithdrawal });
      else {
        const group = INTERVAL_GROUP_OF_CODE.get(ck) ?? "other";
        const label = group === "other" ? `${codeL.label}: ${valueText(r)}` : valueText(r);
        intervals.push({ kind: "other", group, label, start: s, end: e, hormonalWithdrawal: false });
      }
      continue;
    }
    const date = dayOf(r.effectiveDateTime) ?? dayOf(r.issued);
    if (!date) { other(null, `${codeL.label} without a date`); continue; }

    if (ck === OBS.bleeding) {
      if (typeof r.valueBoolean !== "boolean") { other(date, `Menstrual bleeding without a yes/no value (${valueText(r)})`); continue; }
      const d = day(date);
      if (d.bleeding != null && d.bleeding !== r.valueBoolean) issues.push(`${date}: both "bleeding" and "no bleeding" recorded; shown as bleeding.`);
      d.bleeding = d.bleeding === true ? true : r.valueBoolean;
      continue;
    }
    if (ck === OBS.flow) {
      const vl = ccLabel(r.valueCodeableConcept);
      const lvl = FLOW_LEVEL.get(vl.key);
      if (lvl === undefined) { other(date, `Menstrual flow: ${vl.label}`); continue; }
      const d = day(date);
      d.flow = Math.max(d.flow ?? 0, lvl);
      flowSeen.set(date, d.flow);
      continue;
    }
    if (ck === OBS.pain) {
      const v = numberOf(r);
      if (v == null) other(date, `Pain score without a number (${valueText(r)})`);
      else { const d = day(date); d.pain = Math.max(d.pain ?? 0, v); }
      continue;
    }
    if (ck === OBS.symptom || ck === OBS.symptomLoinc) {
      if (!r.valueCodeableConcept) { other(date, `Symptom without a code (${valueText(r)})`); continue; }
      const sk = remember(ccLabel(r.valueCodeableConcept));
      const d = day(date);
      if (!d.symptoms.includes(sk)) d.symptoms.push(sk);
      continue;
    }
    if (ck === OBS.bbt) {
      const v = numberOf(r);
      const unit = r.valueQuantity?.code ?? r.valueQuantity?.unit ?? null;
      if (v == null || (unit !== "Cel" && unit !== "[degF]")) { other(date, `Body temperature: ${valueText(r)}`); continue; }
      units.set(unit, (units.get(unit) ?? 0) + 1);
      const d = day(date);
      d.bbt = v;
      const t = String(r.effectiveDateTime ?? "");
      d.bbtTime = t.length > 10 ? t.slice(11, 16) : null;
      (d as any)._unit = unit;
      continue;
    }
    if (CODED[ck]) {
      const def = CODED[ck];
      const vl = ccLabel(r.valueCodeableConcept);
      const v = r.valueCodeableConcept ? def.tbl.get(vl.key) : undefined;
      if (v === undefined) other(date, `${def.name}: ${r.valueCodeableConcept ? vl.label : valueText(r)}`);
      else def.set(day(date), v);
      continue;
    }
    if (ck === OBS.sleep) {
      let v = numberOf(r);
      const u = r.valueQuantity?.code ?? r.valueQuantity?.unit;
      if (v != null && u === "h") v = Math.round(v * 60);
      if (v == null || (u && u !== "min" && u !== "h")) other(date, `Sleep duration: ${valueText(r)}`);
      else day(date).sleep = v;
      continue;
    }
    if (ck === OBS.pill) {
      if (typeof r.valueBoolean === "boolean") day(date).pill = r.valueBoolean;
      else other(date, `Contraceptive pill log without a yes/no value`);
      continue;
    }
    if (ck === OBS.medicationTaken || ck === OBS.medicationMissed) {
      if (!r.valueCodeableConcept) { other(date, `Medication entry without a medication`); continue; }
      day(date).meds.push(medFact(r.valueCodeableConcept, ck === OBS.medicationTaken));
      continue;
    }
    if (ck === OBS.procedure) {
      const vl = ccLabel(r.valueCodeableConcept);
      const p = PROCEDURE_OF.get(vl.key);
      procedures.push({ kind: p?.kind ?? "other", label: p?.label ?? vl.label, date });
      day(date);
      continue;
    }
    // Any other Observation code: an "other series" (custom series in the cycle-year model).
    let s = otherSeries.get(ck);
    if (!s) otherSeries.set(ck, (s = { key: ck, label: codeL.label, labelled: codeL.known, values: [] }));
    const text = valueText(r);
    const kind = r.valueCodeableConcept ? "coded" : r.valueQuantity ? "quantity" : typeof r.valueBoolean === "boolean" ? "boolean" : "other";
    s.values.push({ date, kind, text, num: numberOf(r) ?? undefined, bool: typeof r.valueBoolean === "boolean" ? r.valueBoolean : undefined, unit: r.valueQuantity?.unit ?? r.valueQuantity?.code });
    day(date).other.push(`${s.label}: ${text}`);
  }

  if (patient.count > 1) issues.push(`The Bundle contains ${patient.count} Patient resources; the header shows the first. Facts are not separated by person.`);
  if (otherSubjects) issues.push(`${otherSubjects} entries refer to a subject other than the record's Patient (${[...otherRefs.keys()].slice(0, 3).join(", ")}); they are shown together with the rest, not separated by person.`);
  // Layer 1 flow without a Layer 0 fact implies it (as the guide's viewers do); conflicts are reported.
  for (const [date, f] of flowSeen) {
    const d = facts.get(date)!;
    if (d.bleeding == null) d.bleeding = f > 0;
    else if (d.bleeding === false && f > 0) { issues.push(`${date}: "no bleeding" recorded with flow "${["none", "spotting", "light", "moderate", "heavy"][f]}"; shown as bleeding.`); d.bleeding = true; }
    else if (d.bleeding === true && f === 0) { issues.push(`${date}: bleeding recorded with flow "none"; shown as bleeding, amount unknown.`); d.flow = null; }
  }
  // Temperatures: one unit for the chart. With mixed units, convert to the more common one.
  let bbtUnit: string | null = null;
  if (units.size) {
    bbtUnit = [...units.entries()].sort((a, b) => b[1] - a[1])[0][0];
    if (units.size > 1) issues.push(`Basal temperatures use more than one unit (${[...units.keys()].join(", ")}); all shown in ${bbtUnit === "Cel" ? "°C" : "°F"}.`);
    for (const d of facts.values()) {
      const u = (d as any)._unit;
      if (u && u !== bbtUnit && d.bbt != null) d.bbt = Math.round((u === "[degF]" ? (d.bbt - 32) * 5 / 9 : d.bbt * 9 / 5 + 32) * 100) / 100;
      delete (d as any)._unit;
    }
  }

  // The window: the declared tracking window, widened if any fact falls outside it.
  const allDates = [...facts.keys(), ...intervals.flatMap((i) => [i.start, i.end]), ...procedures.map((p) => p.date)].sort();
  let start = declared?.start ?? allDates[0] ?? null;
  let end = declared?.end ?? allDates[allDates.length - 1] ?? null;
  if (!start || !end) throw new Error("The Bundle contains no dated entries and no tracking window.");
  if (allDates.length && allDates[0] < start) { issues.push(`Entries start ${allDates[0]}, before the declared tracking window (${start}).`); start = allDates[0]; }
  if (allDates.length && allDates[allDates.length - 1] > end) { issues.push(`Entries run to ${allDates[allDates.length - 1]}, after the declared tracking window (${end}).`); end = allDates[allDates.length - 1]; }
  const n = dayDiff(start, end) + 1;
  if (n > 3700) throw new Error(`The entries span ${n} days; this viewer shows at most about ten years.`);
  const s0 = start;
  const days: DayRec[] = Array.from({ length: n }, (_, i) => facts.get(addDays(s0, i)) ?? emptyDay(addDays(s0, i)));
  intervals.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.label.localeCompare(b.label)));
  procedures.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  otherEntries.sort((a, b) => ((a.date ?? "") < (b.date ?? "") ? -1 : (a.date ?? "") > (b.date ?? "") ? 1 : 0));

  return {
    window: { start, end, days: n, declared: !!declared },
    patient, days,
    subjectProblems: { count: otherSubjects, refs: [...otherRefs.keys()].slice(0, 5) },
    index: (date: string) => dayDiff(s0, date),
    bbtUnit, intervals, procedures, labels,
    otherSeries: [...otherSeries.values()],
    otherEntries, issues,
    entryCount: resources.length,
  };
}

export { systemName };
