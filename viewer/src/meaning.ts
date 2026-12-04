/**
 * meaning.ts — before anything is drawn, set aside the entries whose meaning the viewer would get
 * wrong if it showed them as facts (principle 16: retracted, provisional or negated data is shown
 * as such or not at all).
 *
 * Everything the cycle-year lifter refuses for meaning (codecs/cycle-year/lift/lift.ts, the
 * blocking groups) falls in one of two tiers here. The viewer is a reader, not an encoder, so it
 * may show what it truly understands, with the qualifier:
 *   shown, qualified: an amended or corrected Observation (its value is the current one); a
 *     Condition's clinical status (inactive, remission, recurrence, relapse) and verification
 *     status (confirmed; unconfirmed, provisional, differential), shown in words beside it; a Patient
 *     marked inactive, deceased or linked (a caution in the header); a name with the use usual,
 *     official or nickname (it is the person's name).
 *   set aside, listed with the reason: everything else — entered-in-error, refuted, statuses that
 *     are not settled, not-done procedures, dataAbsentReason, a modifierExtension or implicitRules
 *     this viewer cannot apply, another subject or a focus, a comparator, a Device status or a
 *     Medication status (the page does nothing with them), and a name marked old, maiden, temp or
 *     anonymous (left out of the header in transform.ts).
 * The lifter is not imported: it would add about 79 KB (24 KB gzipped) to the page for a check that
 * needs a few dozen lines. test/meaning.test.ts states the two tiers against the lifter's own report.
 * The viewer's own cards never contain any of these; only a pasted Bundle can.
 */

import { key, labelOf, OBS } from "./vocab.ts";

export type SetAsideGroup = "retracted" | "not-final" | "negated" | "data-absent" | "modifier" | "status-unread" | "other-subject" | "qualified";

/** Plain words for each group, as counted near the top of the record ("1 retracted"). */
export const GROUP_WORDS: Record<SetAsideGroup, { short: string; long: string }> = {
  retracted: { short: "retracted", long: "retracted: marked entered-in-error, or a Condition marked refuted" },
  "not-final": { short: "not final", long: "not a settled fact: status preliminary, registered, cancelled, unknown, or similar" },
  negated: { short: "not done", long: "a procedure recorded as not done" },
  "data-absent": { short: "value missing", long: "a value recorded as missing (dataAbsentReason)" },
  modifier: { short: "with a modifier", long: "carries a modifier extension or implicit rules that change its meaning, which this viewer cannot apply" },
  "status-unread": { short: "with a status this viewer does not apply", long: "a Device with a status, or a medication whose Medication has a status: the status changes what the entry means, and this page does nothing with it" },
  "other-subject": { short: "about someone else", long: "about someone other than this record's person, or about something other than the person (Observation.focus)" },
  qualified: { short: "a bound, not a measurement", long: "a value with a comparator (<, >, …): a bound, not a measurement" },
};
const ORDER: SetAsideGroup[] = ["retracted", "not-final", "negated", "data-absent", "modifier", "status-unread", "other-subject", "qualified"];

export interface SetAside {
  /** index in Bundle.entry */
  index: number;
  resourceType: string;
  /** what it is about: its code's display or text, or its code */
  what: string;
  date: string | null;
  status: string | null;
  groups: SetAsideGroup[];
}

export interface Sorted {
  /** the Bundle with the set-aside entries removed (the input is not changed) */
  bundle: any;
  setAside: SetAside[];
  /** things to say about the record that do not remove an entry (a Patient marked deceased, …) */
  cautions: string[];
}

const FACTS = new Set(["Observation", "MedicationStatement", "Procedure", "Condition"]);
const sortedJson = (v: any): any => (Array.isArray(v) ? v.map(sortedJson) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedJson(v[k])])) : v);
const patientKey = (r: any) => `pat:${JSON.stringify(sortedJson(Object.fromEntries(Object.entries(r).filter(([k]) => !["id", "meta", "text"].includes(k)))))}`;

/** Is there a modifierExtension anywhere inside v? */
function hasModifier(v: any): boolean {
  if (!v || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some(hasModifier);
  for (const [k, x] of Object.entries(v)) {
    if (k === "modifierExtension") return true;
    if (k !== "contained" && k !== "extension" && hasModifier(x)) return true;
  }
  return false;
}

const codingOf = (cc: any) => (Array.isArray(cc?.coding) ? cc.coding : []);
/** A code in words: the viewer's own label, else the Bundle's display or text, else the code. */
const words = (cc: any): string | null => { const c = codingOf(cc)[0]; return (c && (SERIES_NAMES[key(c.system, c.code)] ?? labelOf(c.system, c.code, c.display))) ?? cc?.text ?? (c?.code != null ? String(c.code) : null); };
/** The cycle series' Observation codes in words. */
const SERIES_NAMES: Record<string, string> = {
  [OBS.bleeding]: "Menstrual bleeding", [OBS.flow]: "Menstrual flow", [OBS.symptom]: "Symptom", [OBS.pain]: "Pain score", [OBS.bbt]: "Body temperature",
  [OBS.mucus]: "Cervical mucus", [OBS.ovulationTest]: "Ovulation test", [OBS.pdgTest]: "Progesterone (PdG) test", [OBS.pregnancyTest]: "Pregnancy test",
  [OBS.sex]: "Sexual activity", [OBS.mood]: "Mood", [OBS.energy]: "Energy", [OBS.sleep]: "Sleep duration", [OBS.pill]: "Contraceptive pill",
  [OBS.volume]: "Menstrual fluid volume", [OBS.contraception]: "Contraception", [OBS.pregnancy]: "Pregnancy status", [OBS.lactation]: "Breastfeeding",
};
function whatOf(r: any): string {
  const base = words(r.code ?? r.medicationCodeableConcept);
  if (r.resourceType === "Observation" && typeof r.valueBoolean === "boolean") return `${base ?? "Observation"}: ${r.valueBoolean ? "yes" : "no"}`;
  if (r.resourceType === "Observation" && r.valueCodeableConcept) return `${base ?? "Observation"}: ${words(r.valueCodeableConcept) ?? "a coded value"}`;
  if (r.resourceType === "Observation" && r.valueQuantity) return `${base ?? "Observation"}: ${r.valueQuantity.comparator ?? ""}${r.valueQuantity.value ?? ""} ${r.valueQuantity.unit ?? r.valueQuantity.code ?? ""}`.trim();
  if (r.resourceType === "Patient") return "the record's Patient";
  if (r.resourceType === "Device") return r.deviceName?.[0]?.name ?? "a device";
  return base ?? r.resourceType;
}
function dateOf(r: any): string | null {
  const d = r.effectiveDateTime ?? r.effectivePeriod?.start ?? r.effectiveInstant ?? r.performedDateTime ?? r.performedPeriod?.start ?? r.onsetDateTime ?? r.recordedDate ?? r.issued;
  return typeof d === "string" ? d.slice(0, 10) : null;
}

export function sortByMeaning(bundle: any): Sorted {
  const entries: any[] = Array.isArray(bundle?.entry) ? bundle.entry : [];
  const cautions: string[] = [];
  // references: by fullUrl and by Type/id
  const byUrl = new Map<string, number>(), byTypeId = new Map<string, number>();
  entries.forEach((e, i) => {
    const r = e?.resource;
    if (!r) return;
    if (typeof e.fullUrl === "string") byUrl.set(e.fullUrl, i);
    if (typeof r.resourceType === "string" && typeof r.id === "string") byTypeId.set(`${r.resourceType}/${r.id}`, i);
  });
  const resolve = (ref: any): number | null => {
    const s = typeof ref?.reference === "string" ? ref.reference : null;
    if (!s || s.startsWith("#")) return null;
    const hit = byUrl.get(s);
    if (hit != null) return hit;
    const m = /(?:^|\/)([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/.exec(s);
    return m ? byTypeId.get(`${m[1]}/${m[2]}`) ?? null : null;
  };
  const refKey = (ref: any): string | null => {
    if (ref == null) return null;
    const i = resolve(ref);
    if (i != null) { const r = entries[i].resource; return r.resourceType === "Patient" ? patientKey(r) : `res:${i}`; }
    if (typeof ref.reference === "string") return `ref:${ref.reference.replace(/\/_history\/[^/]+$/, "")}`;
    if (ref.identifier) return `id:${ref.identifier.system ?? ""}|${ref.identifier.value ?? ""}`;
    return "ref:?";
  };
  // the person: what most facts are about, else the first Patient
  const counts = new Map<string, number>();
  for (const e of entries) { const r = e?.resource; if (FACTS.has(r?.resourceType)) { const k = refKey(r.subject); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); } }
  const ranked = [...counts.entries()].filter(([k]) => !k.startsWith("res:")).sort((a, b) => b[1] - a[1]);
  const firstPatient = entries.find((e) => e?.resource?.resourceType === "Patient")?.resource;
  const person = ranked[0]?.[0] ?? (firstPatient ? patientKey(firstPatient) : null);

  const setAside: SetAside[] = [];
  entries.forEach((e, i) => {
    const r = e?.resource;
    if (!r || typeof r !== "object") return;
    const groups = new Set<SetAsideGroup>();
    const rt = r.resourceType;
    if (r.status === "entered-in-error") groups.add("retracted");
    if (hasModifier(r) || r.implicitRules != null || e.modifierExtension != null) groups.add("modifier");
    if (rt === "Patient") {
      const marks = [r.active === false ? "inactive" : "", Object.keys(r).some((k) => k.startsWith("deceased")) && r.deceasedBoolean !== false ? "deceased" : "", r.link ? "linked to another Patient record" : ""].filter(Boolean);
      if (marks.length) cautions.push(`The Patient resource is marked ${marks.join(", ")}; this changes how the record should be read.`);
    }
    if (FACTS.has(rt) && r.subject && refKey(r.subject) !== person) groups.add("other-subject");
    if (rt === "Device" && r.status != null && r.status !== "entered-in-error") groups.add("status-unread");
    if (rt === "Observation") {
      if (r.status !== "final" && r.status !== "amended" && r.status !== "corrected" && r.status !== "entered-in-error") groups.add("not-final");
      if (r.dataAbsentReason || (Array.isArray(r.component) && r.component.some((c: any) => c?.dataAbsentReason))) groups.add("data-absent");
      if (r.focus) groups.add("other-subject");
      if (r.valueQuantity?.comparator || (Array.isArray(r.component) && r.component.some((c: any) => c?.valueQuantity?.comparator))) groups.add("qualified");
    }
    if (rt === "MedicationStatement") {
      if (!["completed", "not-taken", "active", "entered-in-error"].includes(r.status)) groups.add("not-final");
      const med = r.medicationReference ? resolve(r.medicationReference) : null;
      if (med != null && entries[med].resource.resourceType === "Medication" && entries[med].resource.status === "entered-in-error") groups.add("retracted");
      else if (med != null && entries[med].resource.resourceType === "Medication" && entries[med].resource.status != null) groups.add("status-unread");
    }
    if (rt === "Procedure") {
      if (r.status === "not-done") groups.add("negated");
      else if (r.status !== "completed" && r.status !== "entered-in-error") groups.add("not-final");
    }
    if (rt === "Condition") {
      const vs = codingOf(r.verificationStatus).find((c: any) => c?.system === "http://terminology.hl7.org/CodeSystem/condition-ver-status")?.code;
      if (vs === "refuted" || vs === "entered-in-error") groups.add("retracted");
    }
    if (groups.size) setAside.push({ index: i, resourceType: String(rt), what: whatOf(r), date: dateOf(r), status: typeof r.status === "string" ? r.status : null, groups: ORDER.filter((g) => groups.has(g)) });
  });
  if (bundle?.implicitRules != null) cautions.push("The Bundle names implicit rules (Bundle.implicitRules) that may change its meaning; this viewer cannot apply them.");
  const drop = new Set(setAside.map((s) => s.index));
  return { bundle: drop.size ? { ...bundle, entry: entries.filter((_, i) => !drop.has(i)) } : bundle, setAside, cautions };
}

/** "3 entries not shown: 1 retracted, 1 not final, 1 about someone else", counting each entry under its first group. */
export function setAsideSummary(s: SetAside[]): string {
  const by = new Map<SetAsideGroup, number>();
  for (const x of s) by.set(x.groups[0], (by.get(x.groups[0]) ?? 0) + 1);
  return `${s.length} ${s.length === 1 ? "entry" : "entries"} not shown: ${ORDER.filter((g) => by.has(g)).map((g) => `${by.get(g)} ${GROUP_WORDS[g].short}`).join(", ")}`;
}
