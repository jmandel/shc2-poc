/**
 * transform.ts — FHIR Bundle -> per-day facts (the viewer's view model).
 *
 * One record per calendar day, for every category a cycle-year Bundle can carry
 * (bleeding kept as true / false / not recorded). It reads the Bundle only.
 *
 * Nothing is dropped silently:
 *  - Observations with codes this viewer does not know become "other series"
 *    (shown with the Bundle's display, or as an unrecognised code);
 *  - a recognised category with a value outside its scale (an escape code) is
 *    kept in `otherEntries` with its label;
 *  - malformed entries (no date, no value) are kept in `otherEntries` too.
 *
 * It reads only Bundles the codec writes (contract.ts checks this first). Medications are MedicationStatements, procedures Procedures, reported
 * conditions Conditions and the source app a Device (MAPPING.md §1). Procedures dated
 * before the tracking window are surgical history, not facts in the window.
 *
 * Logging-completeness statements are kept as statements. A "complete" bleeding
 * statement marks unlogged days in its range as `bleedInferred` (no bleeding inferred
 * from the person's statement); `bleeding` itself stays null, so nothing inferred is
 * ever taken for a recorded fact.
 */
import {
  COMPONENT_EXCLUSION_REASON, COMPONENT_LOGGED_SERIES, COMPONENT_READING_EXCLUDED, CONDITION_LABELS, COVERAGE_SERIES_OF, COVERAGE_STATUS_OF, ENERGY_OF, FLOW_LEVEL, INTERVAL_GROUP_OF_CODE, INTERVAL_OF,
  MOOD_OF, MUCUS_OF, OBS, OVTEST_OF, PROCEDURE_OF, QUESTION_OF, SEX_OF, TEST_OF,
  key, labelOf, systemName, unknownLabel, unitLabel, VITAL_SIGN_CODES, BP_SYSTOLIC, BP_DIASTOLIC,
  type CoverageStatus, type IntervalGroup, type Mucus, type OvTest, type Sex, type TestResult,
} from "./vocab.ts";
import { addDays, dayDiff } from "./dates.ts";
import { assertFromCodec } from "./contract.ts";

export interface MedFact { key: string; label: string; known: boolean; taken: boolean; dose?: string }
/**
 * A time of day as the record wrote it: local time ("07:10", or "07:10:42" when it has seconds) and
 * the UTC offset in force ("-05:00"). Never converted to the reader's zone.
 */
export interface Stamp { local: string; offset: string; minutes: number }
/** `{ time }` when there is a time, else nothing (a fact with day precision has no time field). */
const withTime = (t: Stamp | null) => (t ? { time: t } : {});
/** The time part of a FHIR dateTime, or null for a date only. */
export function stampOf(dt: unknown): Stamp | null {
  if (typeof dt !== "string") return null;
  const m = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.exec(dt);
  if (!m) return null;
  const secs = m[3] && m[3] !== "00" ? `:${m[3]}` : "";
  return { local: `${m[1]}:${m[2]}${secs}`, offset: m[4] === "Z" ? "+00:00" : m[4]!, minutes: +m[1]! * 60 + +m[2]! };
}
/**
 * One entry of a series on a day, as recorded: its time of day (null: the record gives the day only) and its
 * value in words, with the number where the value is one. A day can hold several entries of a series
 * (pain in the morning and the evening, two blood pressure readings, spotting then flow).
 */
export interface Entry {
  time: Stamp | null;
  /** The value in words, for other series and medications; built-in series keep `value` and are worded by the page. */
  text: string;
  num?: number;
  /** The value as read: bleeding {bleeding, flow}, a level name for coded series, a boolean for the pill log. */
  value?: unknown;
  /** True when a BBT or skinTemp reading was marked disturbed/excluded. */
  excluded?: boolean;
  /** Human-readable exclusion reason, when recorded on an excluded temperature reading. */
  excludeReason?: string;
}
export interface DayRec {
  date: string;
  /**
   * The day's summary fields below hold one value per series for the day, from all its entries:
   * bleeding: any bleeding entry that day; flow: the heaviest; pain: the highest; volume: the day's total;
   * bbt and skinTemp: one reading (the entry without a time, else the earliest), the reading the 3-over-6 rule
   * uses; pill: taken if any entry says taken; every other single-valued series: the latest entry.
   * Every entry, with its time, is in `entries`.
   */
  /** Bleeding: true = bleeding (any entry), false = explicit no bleeding, null = not recorded. */
  bleeding: boolean | null;
  /** Flow: 0 none, 1 spotting, 2 light, 3 moderate, 4 heavy (the day's heaviest); null = not recorded. */
  flow: number | null;
  /** Pain: the day's highest score. */
  pain: number | null;
  /** symptom keys (system|code); labels in ViewModel.labels */
  symptoms: string[];
  bbt: number | null;
  /** true when the day's representative BBT reading was marked disturbed/excluded */
  bbtExcluded: boolean;
  /** measured menstrual fluid, mL */
  volume: number | null;
  /** wearable nightly skin temperature (deviation or absolute; see ViewModel.skinTemp) */
  skinTemp: number | null;
  /** true when the day's representative skin temperature reading was marked disturbed/excluded */
  skinTempExcluded: boolean;
  /** no bleeding entry at all, but inside a range where the person states the bleeding log is complete */
  bleedInferred: boolean;
  /** the day's bleeding entries disagree: some say bleeding, some say no bleeding (each is kept; the day counts as a bleeding day) */
  bleedDisagree: boolean;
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
  /** Readings of vital-sign series on this day, in words, by the series' concept key (one per reading, in time order) */
  vitals: Record<string, string[]>;
  /** Every entry of each series on this day, untimed first then in time order: by series id (bleeding, pain, symptoms, bbt, …, meds) or, for other series, the concept key */
  entries: Record<string, Entry[]>;
  /** number of facts recorded on this day (any category) */
  n: number;
}

export interface Interval { kind: string; group: IntervalGroup; label: string; start: string; end: string; hormonalWithdrawal: boolean }
/** `date` is a full date inside the window; in surgical history it may be YYYY or YYYY-MM. */
export interface ProcedureFact { kind: string; label: string; date: string; time?: Stamp | null }
export interface ConditionFact { key: string; label: string; known: boolean; status: string | null; onset: string | null }
export interface CoverageFact { series: string; label: string; start: string; end: string; status: CoverageStatus }
export interface AnswerFact { question: string; code: string; label: string; date: string; answer: string; text: string; num: number | null; time?: Stamp | null }
export interface OtherEntry { date: string | null; text: string }
/** An Observation code this viewer does not know, with every value recorded under it. */
export interface OtherSeries {
  key: string; label: string; labelled: boolean;
  /** Carries the vital-signs category, or is an R4 vital-sign code. */
  vital: boolean;
  /** For readings with components (one Observation, several values): the components seen, in order of first appearance. */
  components?: { key: string; label: string; unit?: string }[];
  /** Every reading, one per Observation (a day can hold several), with its time when the record gives one. */
  values: { date: string; time?: Stamp | null; kind: "boolean" | "coded" | "quantity" | "components" | "other"; text: string; num?: number; bool?: boolean; unit?: string; parts?: ReadingPart[] }[];
}
/** One component of a reading. */
export interface ReadingPart { key: string; label: string; text: string; num?: number; unit?: string }

/** A reading in words. Blood pressure the conventional way, systolic over diastolic ("128/82 mmHg"),
 *  whatever order the components arrive in; otherwise "label value" per component. */
export function readingText(parts: ReadingPart[]): string {
  const sys = parts.find((p) => p.key === BP_SYSTOLIC), dia = parts.find((p) => p.key === BP_DIASTOLIC);
  const rest = parts.filter((p) => p !== sys && p !== dia);
  const out: string[] = [];
  if (sys && dia && sys.num != null && dia.num != null && sys.unit === dia.unit) out.push(`${sys.num}/${dia.num} ${unitLabel(sys.unit)}`.trim());
  else for (const p of [sys, dia]) if (p) rest.unshift(p);
  for (const p of rest) out.push(`${p.label} ${p.text}`);
  return out.join("; ");
}

export interface ViewModel {
  window: { start: string; end: string; days: number; declared: boolean };
  /** The Bundle carries the SUBSETTED tag: information was removed to fit (a reduced card). */
  reduced: boolean;
  /** present: a Patient resource exists; name/birthDate only when the record carries them */
  patient: { present: boolean; name: string | null; birthDate: string | null; gender: string | null };
  days: DayRec[];
  index: (date: string) => number;
  bbtUnit: string | null;
  /** The UTC offset most of the record's times carry (null when it has no times); a time in another offset says so. */
  usualOffset: string | null;
  /** wearable skin temperature: deviation from the device's baseline or absolute, and its unit */
  skinTemp: { kind: "deviation" | "absolute"; unit: string } | null;
  intervals: Interval[];
  procedures: ProcedureFact[];
  /** procedures dated before the tracking window (year, month or day precision) */
  surgicalHistory: ProcedureFact[];
  conditions: ConditionFact[];
  coverage: CoverageFact[];
  answers: AnswerFact[];
  /** the app the record was exported from (a Device) */
  source: { name: string; version: string | null } | null;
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
  typeof r.valueQuantity?.value === "number" ? r.valueQuantity.value : null;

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
  if (r.valueQuantity) { const u = r.valueQuantity.code ?? r.valueQuantity.unit ?? ""; return `${r.valueQuantity.value} ${unitLabel(u)}`.trim(); }
  if (typeof r.valueBoolean === "boolean") return r.valueBoolean ? "yes" : "no";
  return "(no value)";
}

const hasValue = (r: any) => Object.keys(r).some((k) => k.startsWith("value"));

function emptyDay(date: string): DayRec {
  return {
    date, bleeding: null, flow: null, pain: null, symptoms: [], bbt: null, bbtExcluded: false, volume: null, skinTemp: null, skinTempExcluded: false, bleedInferred: false, bleedDisagree: false, mucus: null, ovTest: null, pdgTest: null,
    pregTest: null, sex: null, mood: null, energy: null, sleep: null, pill: null, meds: [], other: [], vitals: {}, entries: {}, n: 0,
  };
}

type CodedId = "mucus" | "ovTest" | "pdgTest" | "pregTest" | "sex" | "mood" | "energy";
const CODED: Record<string, { id: CodedId; name: string; tbl: Map<string, any> }> = {
  [OBS.mucus]: { id: "mucus", name: "Cervical mucus", tbl: MUCUS_OF },
  [OBS.ovulationTest]: { id: "ovTest", name: "Ovulation test", tbl: OVTEST_OF },
  [OBS.pdgTest]: { id: "pdgTest", name: "Progesterone (PdG) test", tbl: TEST_OF },
  [OBS.pregnancyTest]: { id: "pregTest", name: "Pregnancy test", tbl: TEST_OF },
  [OBS.sex]: { id: "sex", name: "Sexual activity", tbl: SEX_OF },
  [OBS.mood]: { id: "mood", name: "Mood", tbl: MOOD_OF },
  [OBS.energy]: { id: "energy", name: "Energy", tbl: ENERGY_OF },
};
const CODED_IDS: CodedId[] = ["mucus", "ovTest", "pdgTest", "pregTest", "sex", "mood", "energy"];

/** An instant to order entries by: untimed first, then by UTC instant, then by local time. */
const instant = (t: Stamp | null) => {
  if (!t) return -Infinity;
  const o = /^([+-])(\d{2}):(\d{2})$/.exec(t.offset)!;
  const off = (o[1] === "-" ? -1 : 1) * (+o[2] * 60 + +o[3]);
  const secs = t.local.length > 5 ? +t.local.slice(6, 8) : 0;
  return (t.minutes - off) * 60 + secs;
};
export const byTime = (a: { time?: Stamp | null }, b: { time?: Stamp | null }) => instant(a.time ?? null) - instant(b.time ?? null) || (a.time?.minutes ?? 0) - (b.time?.minutes ?? 0);

/** The day's summary values from its entries (see DayRec), entries put in time order. */
function summarise(d: DayRec, bbtUnit: string | null): void {
  for (const es of Object.values(d.entries)) es.sort(byTime);
  const E = d.entries as Record<string, (Entry & { _bleed?: boolean | null; _flow?: number | null; _unit?: string; _v?: unknown; _dt?: string })[]>;
  // bleeding: each entry is a bleeding fact with its flow fact; a flow fact alone says bleeding when its amount is above none
  for (const e of E.bleeding ?? []) {
    const bleed = e._bleed ?? (e._flow != null ? e._flow > 0 : null);
    // bleeding with flow "none" is bleeding of unknown amount
    const flow = bleed === true && e._flow === 0 ? null : e._flow ?? null;
    e.value = { bleeding: bleed, flow };
    e.num = flow ?? undefined;
  }
  const bl = (E.bleeding ?? []).map((e) => e.value as { bleeding: boolean | null; flow: number | null });
  if (bl.length) {
    d.bleeding = bl.some((b) => b.bleeding === true) ? true : bl.some((b) => b.bleeding === false) ? false : null;
    d.bleedDisagree = bl.some((b) => b.bleeding === true) && bl.some((b) => b.bleeding === false);
    const flows = bl.filter((b) => (d.bleeding ? b.bleeding === true && b.flow != null && b.flow > 0 : b.flow != null)).map((b) => b.flow!);
    d.flow = flows.length ? Math.max(...flows) : null;
  }
  const one = (k: string) => E[k]?.[0]; // the untimed entry, else the earliest
  const last = (k: string) => E[k]?.at(-1);
  if (E.pain?.length) d.pain = Math.max(...E.pain.map((e) => e.num!));
  if (E.volume?.length) d.volume = E.volume.reduce((a, e) => a + e.num!, 0);
  if (E.bbt?.length) {
    for (const e of E.bbt) if (bbtUnit && e._unit && e._unit !== bbtUnit) e.num = Math.round((e._unit === "[degF]" ? (e.num! - 32) * 5 / 9 : e.num! * 9 / 5 + 32) * 100) / 100;
    const pick = E.bbt.find((e) => !e.excluded) ?? one("bbt")!;
    d.bbt = pick.num!;
    d.bbtExcluded = !!pick.excluded;
  }
  if (E.skinTemp?.length) {
    const pick = E.skinTemp.find((e) => !e.excluded) ?? one("skinTemp")!;
    d.skinTemp = pick.num!;
    d.skinTempExcluded = !!pick.excluded;
  }
  for (const id of CODED_IDS) if (E[id]?.length) { for (const e of E[id]) e.value = e._v; (d as any)[id] = last(id)!.value; }
  if (E.sleep?.length) d.sleep = last("sleep")!.num!;
  if (E.pill?.length) { for (const e of E.pill) e.value = e._v; d.pill = E.pill.some((e) => e.value === true) ? true : false; }
  for (const es of Object.values(E)) for (const e of es) { delete e._bleed; delete e._flow; delete e._unit; delete e._v; delete e._dt; }
}

export function transformBundle(bundle: any): ViewModel {
  if (!bundle || bundle.resourceType !== "Bundle") throw new Error('Not a FHIR Bundle (resourceType is not "Bundle").');
  // only what the codec writes is drawn: a pasted Bundle reaches here through the lifter and the codec (contract.ts)
  assertFromCodec(bundle);
  const resources: any[] = (Array.isArray(bundle.entry) ? bundle.entry : []).map((e: any) => e?.resource).filter(Boolean);
  const facts = new Map<string, DayRec>();
  const otherEntries: OtherEntry[] = [];
  const otherSeries = new Map<string, OtherSeries>();
  const issues: string[] = [];
  const intervals: Interval[] = [];
  const procedures: ProcedureFact[] = [];
  const conditions: ConditionFact[] = [];
  const coverageRaw: { series: string; label: string; start: string; end: string; status: CoverageStatus }[] = [];
  const answers: AnswerFact[] = [];
  let source: ViewModel["source"] = null;
  let skinTemp: ViewModel["skinTemp"] = null;
  const deviceRefs = new Set<string>();
  const labels = new Map<string, { label: string; known: boolean }>();
  const units = new Map<string, number>(); // bbt unit -> count
  let declared: { start: string; end: string } | null = null;
  const patient = { present: false, name: null as string | null, birthDate: null as string | null, gender: null as string | null };
  for (const e of Array.isArray(bundle.entry) ? bundle.entry : []) if (e?.resource?.resourceType === "Device") {
    if (e.fullUrl) deviceRefs.add(e.fullUrl);
    if (e.resource.id) deviceRefs.add(`Device/${e.resource.id}`);
  }

  const day = (date: string) => { let d = facts.get(date); if (!d) facts.set(date, (d = emptyDay(date))); d.n++; return d; };
  const other = (date: string | null, text: string) => {
    otherEntries.push({ date, text });
    if (date) day(date).other.push(text);
  };
  /** An entry of a series on a day; the raw dateTime pairs a flow fact with its bleeding fact. */
  const entry = (date: string, series: string, e: Entry & { _dt?: string; _bleed?: boolean | null; _flow?: number | null; _unit?: string; _v?: unknown }) => {
    const d = day(date);
    (d.entries[series] ??= []).push(e);
    return d;
  };
  const remember = (l: { key: string; label: string; known: boolean }) => { if (!labels.has(l.key)) labels.set(l.key, { label: l.label, known: l.known }); return l.key; };
  const medFact = (cc: any, taken: boolean): MedFact => { const l = ccLabel(cc); remember(l); return { key: l.key, label: l.label, known: l.known, taken }; };

  for (const r of resources) {
    const rt = r.resourceType;
    if (rt === "Patient") {
      patient.present = true;
      const n = Array.isArray(r.name) ? r.name[0] ?? null : null;
      const nm = n ? [...(n.given ?? []), n.family].filter(Boolean).join(" ") : "";
      patient.name = nm || null;
      patient.birthDate = typeof r.birthDate === "string" ? r.birthDate : null;
      patient.gender = typeof r.gender === "string" ? r.gender : null;
      continue;
    }
    if (rt === "Device") {
      if (source) { other(null, "A second Device (source app); the first is shown"); continue; }
      const n = Array.isArray(r.deviceName) ? r.deviceName[0]?.name : null;
      const v = Array.isArray(r.version) ? r.version[0]?.value : null;
      source = { name: typeof n === "string" && n ? n : "an unnamed device", version: typeof v === "string" ? v : null };
      continue;
    }
    const devRef = r.device?.reference;
    if (typeof devRef === "string" && !deviceRefs.has(devRef)) issues.push(`An entry refers to a device (${devRef}) that is not in the record.`);
    if (rt === "Condition") {
      const l = ccLabel(r.code);
      const cl = CONDITION_LABELS.get(l.key);
      const status = codings(r.clinicalStatus)[0]?.code ?? null;
      const onset = typeof r.onsetDateTime === "string" ? r.onsetDateTime : null;
      remember({ key: l.key, label: cl ?? l.label, known: !!cl || l.known });
      conditions.push({ key: l.key, label: cl ?? l.label, known: !!cl || l.known, status: typeof status === "string" ? status : null, onset });
      continue;
    }
    if (rt === "Procedure") {
      const raw = typeof r.performedDateTime === "string" ? r.performedDateTime : null;
      const date = dayOf(raw) ?? (raw && /^\d{4}(-\d{2})?$/.test(raw) ? raw : null);
      const l = ccLabel(r.code);
      const p = PROCEDURE_OF.get(l.key);
      if (date) procedures.push({ kind: p?.kind ?? "other", label: p?.label ?? l.label, date, ...withTime(stampOf(raw)) });
      else other(null, `Procedure without a date: ${l.label}`);
      continue;
    }
    if (rt === "MedicationStatement") {
      const date = dayOf(r.effectiveDateTime);
      const ml = ccLabel(r.medicationCodeableConcept);
      if (!date) { other(null, `Medication without a date: ${ml.label}`); continue; }
      const mf = medFact(r.medicationCodeableConcept, r.status === "completed");
      const dq = r.dosage?.[0]?.doseAndRate?.[0]?.doseQuantity;
      if (dq && typeof dq.value === "number") {
        const u = unitLabel(dq.code ?? dq.unit ?? "");
        mf.dose = `${dq.value}${u ? ` ${u}` : ""}`;
      }
      const medText = `${mf.label}${mf.dose ? ` ${mf.dose}` : ""}${mf.taken ? "" : ", not taken"}`;
      entry(date, "meds", { time: stampOf(r.effectiveDateTime), text: medText }).meds.push(mf);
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
    if (ck === OBS.coverage) {
      const s = dayOf(r.effectivePeriod?.start), e = dayOf(r.effectivePeriod?.end);
      const status = r.valueCodeableConcept ? COVERAGE_STATUS_OF.get(ccLabel(r.valueCodeableConcept).key) : undefined;
      const comp = (Array.isArray(r.component) ? r.component : []).find((c: any) => ccLabel(c.code).key === COMPONENT_LOGGED_SERIES);
      const sl = comp?.valueCodeableConcept ? ccLabel(comp.valueCodeableConcept) : null;
      if (!s || !e || !status || !sl) { other(s, `Logging-completeness statement that this viewer cannot read (${valueText(r)})`); continue; }
      const known = COVERAGE_SERIES_OF.get(sl.key);
      coverageRaw.push({ series: known?.series ?? sl.key, label: known?.label ?? sl.label, start: s, end: e, status });
      continue;
    }
    const question = QUESTION_OF.get(ck);
    if (question) {
      const date = dayOf(r.effectiveDateTime);
      if (!date) { other(null, `${question.label} without a date`); continue; }
      if (question.answers) {
        const vl = r.valueCodeableConcept ? ccLabel(r.valueCodeableConcept) : null;
        const a = vl ? question.answers.get(vl.key) : undefined;
        answers.push({ question: question.id, code: question.code, label: question.label, date, answer: a?.id ?? vl?.key ?? "", text: a?.label ?? (vl ? vl.label : valueText(r)), num: null, ...withTime(stampOf(r.effectiveDateTime)) });
      } else {
        const v = numberOf(r);
        answers.push({ question: question.id, code: question.code, label: question.label, date, answer: String(v ?? ""), text: v == null ? valueText(r) : `${v}${question.unit ? ` ${question.unit}` : ""}`, num: v, ...withTime(stampOf(r.effectiveDateTime)) });
      }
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
    // the fact's time of day, never made up; each Observation is one entry of its series on its day
    const stamp = stampOf(r.effectiveDateTime);
    const dt = String(r.effectiveDateTime ?? "");

    if (ck === OBS.bleeding) {
      if (typeof r.valueBoolean !== "boolean") { other(date, `Menstrual bleeding without a yes/no value (${valueText(r)})`); continue; }
      entry(date, "bleeding", { time: stamp, text: "", _dt: dt, _bleed: r.valueBoolean, _flow: null });
      continue;
    }
    if (ck === OBS.flow) {
      const vl = ccLabel(r.valueCodeableConcept);
      const lvl = FLOW_LEVEL.get(vl.key);
      if (lvl === undefined) { other(date, `Menstrual flow: ${vl.label}`); continue; }
      // a flow fact follows its bleeding fact, with the same date and time
      const mine = (day(date).entries.bleeding ?? []).find((e: any) => e._dt === dt && e._flow == null);
      if (mine) (mine as any)._flow = lvl;
      else entry(date, "bleeding", { time: stamp, text: "", _dt: dt, _bleed: null, _flow: lvl });
      continue;
    }
    if (ck === OBS.pain) {
      const v = numberOf(r);
      if (v == null) other(date, `Pain score without a number (${valueText(r)})`);
      else entry(date, "pain", { time: stamp, text: `${v} of 10`, num: v });
      continue;
    }
    if (ck === OBS.symptom) {
      if (!r.valueCodeableConcept) { other(date, `Symptom without a code (${valueText(r)})`); continue; }
      const l = ccLabel(r.valueCodeableConcept);
      const sk = remember(l);
      const d = entry(date, "symptoms", { time: stamp, text: labels.get(sk)?.label ?? l.label });
      if (!d.symptoms.includes(sk)) d.symptoms.push(sk);
      continue;
    }
    const tempExcl = (obs: any): { excluded?: boolean; excludeReason?: string } => {
      const comps: any[] = Array.isArray(obs.component) ? obs.component : [];
      const ex = comps.some((c) => ccLabel(c?.code).key === COMPONENT_READING_EXCLUDED && c?.valueBoolean === true);
      if (!ex) return {};
      const rc = comps.find((c) => ccLabel(c?.code).key === COMPONENT_EXCLUSION_REASON && c?.valueCodeableConcept);
      const reason = rc ? ccLabel(rc.valueCodeableConcept).label : undefined;
      return { excluded: true, ...(reason ? { excludeReason: reason } : {}) };
    };
    if (ck === OBS.bbt) {
      const v = numberOf(r);
      const unit = r.valueQuantity?.code ?? r.valueQuantity?.unit ?? null;
      if (v == null || (unit !== "Cel" && unit !== "[degF]")) { other(date, `Basal body temperature: ${valueText(r)}`); continue; }
      units.set(unit, (units.get(unit) ?? 0) + 1);
      entry(date, "bbt", { time: stamp, text: "", num: v, _unit: unit, ...tempExcl(r) });
      continue;
    }
    if (ck === OBS.volume) {
      const v = numberOf(r);
      const u = r.valueQuantity?.code ?? r.valueQuantity?.unit;
      if (v == null || u !== "mL") other(date, `Menstrual fluid volume: ${valueText(r)}`);
      else entry(date, "volume", { time: stamp, text: `${v} mL`, num: v });
      continue;
    }
    if (ck === OBS.skinTempDeviation || ck === OBS.skinTempAbsolute) {
      const v = numberOf(r);
      const kind = ck === OBS.skinTempDeviation ? "deviation" : "absolute";
      const unit = r.valueQuantity?.code ?? r.valueQuantity?.unit;
      if (v == null || (unit !== "Cel" && unit !== "[degF]")) { other(date, `Skin temperature: ${valueText(r)}`); continue; }
      if (skinTemp && (skinTemp.kind !== kind || skinTemp.unit !== unit)) { other(date, `Skin temperature (${kind}, ${unit}): ${valueText(r)}`); continue; }
      skinTemp ??= { kind, unit };
      entry(date, "skinTemp", { time: stamp, text: "", num: v, ...tempExcl(r) });
      continue;
    }
    if (CODED[ck]) {
      const def = CODED[ck];
      const vl = ccLabel(r.valueCodeableConcept);
      const v = r.valueCodeableConcept ? def.tbl.get(vl.key) : undefined;
      if (v === undefined) other(date, `${def.name}: ${r.valueCodeableConcept ? vl.label : valueText(r)}`);
      else entry(date, def.id, { time: stamp, text: "", _v: v } as any);
      continue;
    }
    if (ck === OBS.sleep) {
      let v = numberOf(r);
      const u = r.valueQuantity?.code ?? r.valueQuantity?.unit;
      if (v != null && u === "h") v = Math.round(v * 60);
      if (v == null || (u && u !== "min" && u !== "h")) other(date, `Sleep duration: ${valueText(r)}`);
      else entry(date, "sleep", { time: stamp, text: "", num: v });
      continue;
    }
    if (ck === OBS.pill) {
      if (typeof r.valueBoolean === "boolean") entry(date, "pill", { time: stamp, text: r.valueBoolean ? "taken" : "missed", _v: r.valueBoolean } as any);
      else other(date, `Contraceptive pill log without a yes/no value`);
      continue;
    }
    // Any other Observation code: an "other series" (custom series in the cycle-year model).
    let s = otherSeries.get(ck);
    const vital = (Array.isArray(r.category) ? r.category : []).some((c: any) => (c?.coding ?? []).some((x: any) => x?.code === "vital-signs")) || VITAL_SIGN_CODES.has(ck);
    if (!s) otherSeries.set(ck, (s = { key: ck, label: codeL.label, labelled: codeL.known, vital, values: [] }));
    s.vital ||= vital;
    const comps = Array.isArray(r.component) && r.component.length && !hasValue(r) ? r.component : null;
    if (comps) {
      const parts: ReadingPart[] = comps.map((c: any) => {
        const l = ccLabel(c.code);
        const unit = c.valueQuantity ? c.valueQuantity.code ?? c.valueQuantity.unit : undefined;
        return { key: l.key, label: l.label, text: valueText(c), num: numberOf(c) ?? undefined, unit };
      });
      s.components ??= [];
      for (const p of parts) if (!s.components.some((k) => k.key === p.key)) s.components.push({ key: p.key, label: p.label, unit: p.unit });
      const text = readingText(parts);
      s.values.push({ date, time: stamp, kind: "components", text, parts });
      const d = entry(date, ck, { time: stamp, text });
      if (s.vital) (d.vitals[ck] ??= []).push(text); else d.other.push(`${s.label}: ${text}`);
      continue;
    }
    const text = valueText(r);
    const kind = r.valueCodeableConcept ? "coded" : r.valueQuantity ? "quantity" : typeof r.valueBoolean === "boolean" ? "boolean" : "other";
    s.values.push({ date, time: stamp, kind, text, num: numberOf(r) ?? undefined, bool: typeof r.valueBoolean === "boolean" ? r.valueBoolean : undefined, unit: r.valueQuantity?.code ?? r.valueQuantity?.unit });
    const d = entry(date, ck, { time: stamp, text, num: numberOf(r) ?? undefined });
    if (s.vital) (d.vitals[ck] ??= []).push(text); else d.other.push(`${s.label}: ${text}`);
  }

  // Temperatures: one unit for the chart. With mixed units, convert to the more common one.
  let bbtUnit: string | null = null;
  if (units.size) {
    bbtUnit = [...units.entries()].sort((a, b) => b[1] - a[1])[0][0];
    if (units.size > 1) issues.push(`Basal temperatures use more than one unit (${[...units.keys()].join(", ")}); all shown in ${bbtUnit === "Cel" ? "°C" : "°F"}.`);
  }
  for (const d of facts.values()) summarise(d, bbtUnit);

  // Procedures dated before the declared window (any precision) are surgical history.
  const surgicalHistory = declared ? procedures.filter((p) => p.date < declared!.start || p.date.length < 10) : procedures.filter((p) => p.date.length < 10);
  const inWindow = procedures.filter((p) => !surgicalHistory.includes(p));
  procedures.length = 0;
  procedures.push(...inWindow);
  for (const p of procedures) day(p.date);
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
  surgicalHistory.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  answers.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // Logging completeness: a series' own statement overrides "all" where both apply.
  const coverage = coverageRaw.sort((a, b) => (a.start < b.start ? -1 : 1));
  const statusOn = (series: string, date: string): CoverageStatus | null => {
    const own = coverage.find((c) => c.series === series && c.start <= date && date <= c.end);
    if (own) return own.status;
    return coverage.find((c) => c.series === "all" && c.start <= date && date <= c.end)?.status ?? null;
  };
  for (const d of days) if (d.bleeding == null && statusOn("bleeding", d.date) === "complete") d.bleedInferred = true;
  procedures.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  otherEntries.sort((a, b) => ((a.date ?? "") < (b.date ?? "") ? -1 : (a.date ?? "") > (b.date ?? "") ? 1 : 0));

  return {
    window: { start, end, days: n, declared: !!declared },
    reduced: (Array.isArray(bundle.meta?.tag) ? bundle.meta.tag : []).some((t: any) => t?.code === "SUBSETTED" && t?.system === "http://terminology.hl7.org/CodeSystem/v3-ObservationValue"),
    patient, days,
    index: (date: string) => dayDiff(s0, date),
    bbtUnit, usualOffset: usualOffsetOf(days, procedures, answers), skinTemp, intervals, procedures, surgicalHistory, conditions, coverage, answers, source, labels,
    otherSeries: [...otherSeries.values()],
    otherEntries, issues,
    entryCount: resources.length,
  };
}

/** The person's stated logging completeness for a series on a date ("all" applies where the series has no statement of its own). */
export function coverageOn(vm: ViewModel, series: string, date: string): CoverageStatus | null {
  const own = vm.coverage.find((c) => c.series === series && c.start <= date && date <= c.end);
  if (own) return own.status;
  return vm.coverage.find((c) => c.series === "all" && c.start <= date && date <= c.end)?.status ?? null;
}

export { systemName };

/** The offset most times in the record carry. */
function usualOffsetOf(days: DayRec[], procedures: ProcedureFact[], answers: AnswerFact[]): string | null {
  const n = new Map<string, number>();
  const add = (t: Stamp | null | undefined) => { if (t) n.set(t.offset, (n.get(t.offset) ?? 0) + 1); };
  for (const d of days) for (const es of Object.values(d.entries)) for (const e of es) add(e.time);
  for (const p of procedures) add(p.time);
  for (const a of answers) add(a.time);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
/** A time as the record wrote it, with its offset only when it differs from the record's usual one: "07:10", "14:05 (UTC+01:00)". */
export function stampText(t: Stamp, usual: string | null): string {
  return t.offset === usual ? t.local : `${t.local} (UTC${t.offset.replace("-", "−")})`;
}
