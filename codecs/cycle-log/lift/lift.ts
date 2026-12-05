/**
 * lift.ts — any FHIR R4 Bundle that says things the cycle-log model can say → a model,
 * plus a report on every input resource.
 *
 *   lift(bundle, options?) → { ok, model, report }
 *
 * fromBundle (to-bundle.ts) accepts only the exact shape toBundle emits. lift accepts any
 * shape: any ids, fullUrls, entry order, reference style, contained or separate Patient,
 * several codings, codes never seen before (they become escapes or custom series), units
 * that convert exactly, times of day, one-day Periods, and so on. LIFT.md lists the
 * boundaries, the reasons and the equivalence list.
 *
 * Every input resource ends in exactly one outcome:
 *   exact     carried; toBundle(model) says the same, modulo the equivalence list (equiv.ts)
 *   changed   carried with named changes (each a Note with a reason code)
 *   excluded  left out, with the reason
 * Some drops change what the rest means (R4 isModifier elements, a status other than
 * final, dataAbsentReason, negation, a subject that is not the person, a comparator).
 * Those are BLOCKING: lift refuses (ok false, model null) unless options.allow names
 * their reason group. Strict mode refuses on any change or exclusion at all.
 */
import {
  BBT_RANGE, BLEEDING, BUILTIN_CONCEPTS, CODED_SERIES, EXCLUDE_REASON, EXCLUDED_COMP, EXCLUDE_REASON_BY_KEY, EXCLUDE_REASON_COMP, FLOW_VALUE, LIMITS, MAX_DATE, MAX_DAYS, MAX_FACTS,
  MIN_DATE, OBS, QUESTIONS, QUESTION_NAMES, R4_VITAL_SIGN_CODES, RESERVED_SERIES_CODES, SKIN_TEMP_RANGE, SYS, UCUM_VITALS_COMMON, VITAL_SIGNS, VITAL_SIGN_PROFILES,
  addDays, answerKey, answerNames, ccToKey, codingToKey, conceptKey, countFacts, conceptProblem, dayDiff, decimalParts, emptyModel, errors, fromDecimalParts, fromHundredths, isBuiltinDisplayKey, isCodeableConcept, isCodedQuestion, isDate,
  isHistoryDate, isPartialDate, isTextOnlyKey, keyToCC, labelProblem, normalize, textOnlyKey, toHundredths,
  type Answer, type Bleeding, type CodeableConcept, type CodedSeries, type ConceptKey, type ConditionEntry, type CustomComponent, type CustomComponentsEntry, type CustomComponentValue, type CustomSeries, type CycleLog, type DateTime, type ExcludeReason, type Interval, type MedDose, type MedEntry, type ObservationEntry, type Procedure, type Question, type TempEntry,
} from "../model.ts";
import { PROFILE_URL, profileNameOf } from "../to-bundle.ts";

type Json = any;

/* ------------------------------------------------------------------ */
/* Reasons                                                             */
/* ------------------------------------------------------------------ */

/** Groups of blocking reasons a caller can allow. Allowing a group never carries the item while ignoring it: the item is left out. */
export const ALLOW_GROUPS = {
  retracted: "status entered-in-error (any resource), Condition.verificationStatus refuted or entered-in-error",
  "not-final": "Observation status other than final, MedicationStatement status other than completed / not-taken / active, Procedure status other than completed",
  negated: "Procedure status not-done",
  "data-absent": "Observation.dataAbsentReason (a fact recorded as missing)",
  modifier: "modifierExtension anywhere, implicitRules, Patient.active, Patient.deceased[x], Patient.link, HumanName.use, Device.status, Medication.status, Condition.clinicalStatus other than active / resolved, Condition.verificationStatus confirmed",
  "other-subject": "a fact whose subject is not the person (another Patient, a Group, an unresolved reference when the person is known), or with Observation.focus",
  qualified: "Quantity.comparator (<, <=, >=, >, ad)",
  uncertain: "Condition.verificationStatus unconfirmed, provisional or differential",
} as const;
export type AllowGroup = keyof typeof ALLOW_GROUPS;

/** Every reason a note can give. `group` marks a blocking reason. */
export const REASONS: Record<string, { text: string; group?: AllowGroup }> = {
  // blocking
  "entered-in-error": { text: "status entered-in-error: the resource was retracted", group: "retracted" },
  "refuted": { text: "Condition.verificationStatus refuted or entered-in-error", group: "retracted" },
  "status-not-final": { text: "status other than final / completed: not a settled fact", group: "not-final" },
  "status-amended": { text: "Observation status amended or corrected: the model holds only final facts", group: "not-final" },
  "not-done": { text: "Procedure status not-done: a negation the model cannot carry", group: "negated" },
  "data-absent": { text: "Observation.dataAbsentReason: a value recorded as missing", group: "data-absent" },
  "modifier-extension": { text: "modifierExtension or implicitRules: changes the meaning of what contains it", group: "modifier" },
  "patient-modifier": { text: "Patient.active, deceased[x] or link: changes how the record is read, and the model cannot hold it", group: "modifier" },
  "condition-status-modifier": { text: "Condition.clinicalStatus the model cannot hold (inactive, remission, recurrence, relapse)", group: "modifier" },
  "verification-status": { text: "Condition.verificationStatus confirmed: the model's conditions carry no verification status", group: "modifier" },
  "name-use": { text: "HumanName.use: the model's name has no use, so a name with one cannot be carried", group: "modifier" },
  "device-status": { text: "Device.status: the model's source application has no status", group: "modifier" },
  "medication-status": { text: "Medication.status of the Medication a MedicationStatement uses: the model's medications have no status", group: "modifier" },
  "other-subject": { text: "the subject is not the person the card is about", group: "other-subject" },
  "focus": { text: "Observation.focus: the fact is about something other than the subject", group: "other-subject" },
  "comparator": { text: "Quantity.comparator: the value is a bound, not a measurement", group: "qualified" },
  "unconfirmed": { text: "Condition.verificationStatus unconfirmed / provisional / differential", group: "uncertain" },
  // exclusions
  "no-place": { text: "resource type with no place in the model" },
  "second-patient": { text: "a Patient other than the person" },
  "unreferenced-device": { text: "a Device no fact names as its source" },
  "several-devices": { text: "facts name several Devices; the model has one source application" },
  "device-unnamed": { text: "a Device without a name" },
  "medication-resource": { text: "a Medication resource (its code is carried where a MedicationStatement references it)" },
  "outside-window": { text: "dated outside the allowed date range or caller window" },
  "over-400-days": { text: `dated before the latest ${MAX_DAYS.toLocaleString("en-US")} days (the model holds at most ${MAX_DAYS.toLocaleString("en-US")})` },
  "no-date": { text: "no usable date (effective[x] / performed[x] missing or not a date)" },
  "spans-days": { text: "a Period over several days for a per-day fact" },
  "no-value": { text: "no value[x]" },
  "value-type": { text: "a value type the model lacks (string, Range, Ratio, SampledData, time, dateTime, Period)" },
  "bad-code": { text: "no coding or valid text the model can carry" },
  "vital-sign-code": { text: "an R4 vital-sign LOINC code used as a state over days: intervals may not use them" },
  "vital-sign-profile": { text: "a vital sign whose R4 profile fixes a shape this resource does not have (a quantity for heart rate, weight, ...; components for blood pressure)" },
  "value-and-components": { text: "a reading with a value of its own and components, for a code whose profile has components only (blood pressure)" },
  "component-dropped": { text: "a component the model cannot carry (an unsupported value type, no value, a unit that does not convert); the rest of the reading is carried" },
  "profile-component": { text: "a blood-pressure (or other profiled) component the model cannot carry; carrying the rest alone would mislead, so the reading is left out" },
  "reserved-code": { text: "a built-in series code used in a way the built-in cannot carry" },
  "out-of-range": { text: "a value outside the model's range for the field" },
  "unit": { text: "a unit the field cannot take and that does not convert exactly" },
  "precision": { text: "more decimals than the field holds" },
  "conflict": { text: "statements the model cannot hold together: skin temperature of another kind than the card's" },
  "flow-unknown": { text: "a flow value outside the model's flow categories" },
  "limit": { text: "over a model limit (32 custom series, 16 components, 256 intervals, 512 procedures, 20,000 facts)" },
  "malformed": { text: "not a well-formed resource of its type" },
  // changes (carried)
  "time-dropped": { text: "a time of day not carried: the detail says why (no seconds, no UTC offset, an offset the model cannot hold, an interval or a Period)" },
  "time-fraction": { text: "fractional seconds dropped from a time of day (the model holds whole seconds)" },
  "guide-code": { text: "a Period Tracking guide code (https://cycle.fhir.me/CodeSystem/cycle) recoded to the project's own concept, with the guideCodes option" },
  "period-to-day": { text: "a Period within one day read as that day" },
  "period-clipped": { text: "an interval clipped to the allowed date range or caller window, or an open end closed at the latest date" },
  "element-dropped": { text: "an element the model has no place for" },
  "extension-dropped": { text: "an extension (not a modifier)" },
  "text-dropped": { text: "CodeableConcept.text or narrative dropped" },
  "coding-dropped": { text: "additional codings dropped; one coding is kept" },
  "category-dropped": { text: "Observation.category dropped" },
  "value-as-quantity": { text: "valueInteger carried as a quantity with unit 1" },
  "rounded": { text: "rounded to the field's resolution" },
  "layer0-added": { text: "the model's bleeding fact added, implied by a flow fact" },
  "device-attributed": { text: "attributed to the card's source application, which the resource did not name" },
  "asserter": { text: "Condition.asserter, someone other than the person, replaced by the person (the model's conditions are what the person reports)" },
  "asserter-added": { text: "Condition.asserter, absent, set to the person (the model's conditions are what the person reports)" },
  "label-conflict": { text: "a concept with several displays or text labels; the most frequent is kept" },
  "label-dropped": { text: "a display or text the model cannot carry as a label (too long or badly formed)" },
  "name-reduced": { text: "patient name reduced to one family name and up to three given names" },
  "birthdate-dropped": { text: "a birth date outside 1900..2150 or not a FHIR date" },
  "onset-dropped": { text: "a condition onset the model cannot carry" },
  "bundle-element": { text: "a Bundle element with no place in the model" },
  "bundle-type": { text: "a Bundle of another type read as a collection" },
  "medication-inlined": { text: "medicationReference resolved to the Medication's code" },
  "window-inferred": { text: "the date window was set by the caller" },
  "unit-assumed": { text: "a Quantity without a UCUM system read by its unit string" },
  "subsetted-resource": { text: "a resource tagged SUBSETTED: carried, and the card is marked reduced (the model's flag is card-wide)" },
  "time-spelling": { text: "a time of day spelled another way: Z for +00:00, or zero fractional seconds" },
  "unit-converted": { text: "a quantity in another UCUM unit that converts exactly into the one the card uses" },
  "fixed-display-added": { text: "the fixed display of a built-in Observation code (or the vital-signs category) absent; the card writes it" },
  "label-added": { text: "a concept labelled on some of its occurrences but not this one; the card writes the label on every occurrence" },
  "subject-added": { text: "a fact without a subject in a Bundle about one person; the card names the person" },
  "patient-added": { text: "no Patient in the Bundle, or an empty one (not valid R4: bdl-5); the card writes the identity-free Patient" },
  "category-added": { text: "the vital-signs category absent on a vital-sign code; the card writes it" },
  "contained-patient": { text: "the Patient contained in a fact rather than an entry of its own" },
  "reference-spelling": { text: "a reference R4 does not resolve in a Bundle (relative Type/id without a RESTful base, or version-specific), read by its type and id: one entry has them" },
  "state-merged": { text: "a state over days given as daily facts or as Periods that overlap or touch; the card writes one Period" },
  "wrapped": { text: "a single resource rather than a collection Bundle" },
  "identity-left-out": { text: "the person's Patient was left out for a modifier: the card carries the identity-free Patient, with no name and no birth date" },
};

/**
 * How each R4 isModifier element of the types the lifter reads is handled (Bundle, Patient,
 * Device, Observation, MedicationStatement, Procedure, Condition, Medication, and the data
 * types Quantity, HumanName, Identifier). lift.test.ts derives the list from the R4
 * StructureDefinitions and fails if one is missing here.
 */
export const MODIFIER_HANDLING: Record<string, string> = {
  "*.modifierExtension": "anywhere in a resource (every backbone element: Observation.component / referenceRange, Condition.stage / evidence, Procedure.performer / focalDevice, Device.deviceName / version / property / udiCarrier / specialization, Medication.ingredient / batch, Patient.contact / communication / link, ...), in a Medication a MedicationStatement uses, on Bundle.link and on a Bundle entry (entry, search, request, response): blocking (modifier); when allowed the resource is left out, never carried with the extension ignored (on Bundle.link: the link, which is never carried)",
  "*.implicitRules": "blocking (modifier); when allowed the resource is left out (on the Bundle: the Bundle is read without it)",
  "Observation.status": "final is carried; any other status is blocking (amended / corrected: status-amended; entered-in-error: retracted; others: not-final) and the fact is left out when allowed",
  "MedicationStatement.status": "completed → taken, not-taken → not-taken; entered-in-error blocking (retracted); active, intended, stopped, on-hold, unknown blocking (not-final), left out when allowed",
  "Procedure.status": "completed is carried; not-done blocking (negated); entered-in-error blocking (retracted); any other blocking (not-final); left out when allowed",
  "Condition.clinicalStatus": "active / resolved carried; any other value (inactive, remission, recurrence, relapse) blocking (modifier), the condition left out when allowed",
  "Condition.verificationStatus": "every value blocks (the model's conditions carry none): confirmed (modifier), unconfirmed / provisional / differential (uncertain), refuted / entered-in-error (retracted); the condition is left out when allowed",
  "Device.status": "every value blocks: entered-in-error (retracted), any other (modifier); when allowed the Device is left out, so the card names no source and the facts that named it are carried without it",
  "Medication.status": "every value blocks on each MedicationStatement that uses the Medication: entered-in-error (retracted), any other (modifier); the statement is left out when allowed",
  "Patient.active": "any value blocks (modifier); when allowed the Patient is left out: the card carries the identity-free Patient, with no name and no birth date, and the facts stay about the person",
  "Patient.deceased[x]": "any value blocks (modifier); when allowed, as Patient.active",
  "Patient.link": "blocks (modifier); when allowed, as Patient.active",
  "HumanName.use": "any value blocks (modifier); when allowed that name is left out, and the Patient is carried with a name that has no use, if it has one",
  "Identifier.use": "identifiers are never carried; the identifier is dropped whole with its use (element-dropped)",
  "ContactPoint.use": "telecom is never carried; dropped whole with its use (element-dropped)",
  "Address.use": "addresses are never carried; dropped whole with its use (element-dropped)",
  "Quantity.comparator": "blocking (qualified), on a value or a component; the fact is left out when allowed",
};

/**
 * Whether each reason loses information. One note that loses information anywhere in the
 * report makes the lifted card `reduced` (Bundle tag SUBSETTED): the card is then not
 * everything the sender had. Equivalences (equiv.ts E1–E15) and exact conversions are
 * not notes at all. lift.test.ts checks that this table and REASONS name the same codes.
 */
export const LOSES: Record<string, { loses: boolean; why: string }> = {
  // blocking: reported only when allowed; the item is then left out, or carried without the element
  "entered-in-error": { loses: true, why: "a retracted resource is left out" },
  "refuted": { loses: true, why: "a refuted condition is left out" },
  "status-not-final": { loses: true, why: "the fact is left out" },
  "status-amended": { loses: true, why: "the amended or corrected fact is left out" },
  "not-done": { loses: true, why: "the negated procedure is left out" },
  "data-absent": { loses: true, why: "the record that a value is missing is left out" },
  "modifier-extension": { loses: true, why: "the resource is left out" },
  "patient-modifier": { loses: true, why: "the Patient is left out: the card carries no identity" },
  "condition-status-modifier": { loses: true, why: "the condition is left out" },
  "verification-status": { loses: true, why: "the condition is left out" },
  "name-use": { loses: true, why: "that name is left out" },
  "device-status": { loses: true, why: "the source application is left out" },
  "medication-status": { loses: true, why: "the medication fact is left out" },
  "other-subject": { loses: true, why: "a fact about someone else is left out" },
  "focus": { loses: true, why: "the fact is left out" },
  "comparator": { loses: true, why: "the bounded value is left out" },
  "unconfirmed": { loses: true, why: "the uncertain condition is left out" },
  // left out
  "no-place": { loses: true, why: "the resource is left out" },
  "second-patient": { loses: true, why: "the resource is left out" },
  "unreferenced-device": { loses: true, why: "the resource is left out" },
  "several-devices": { loses: true, why: "the sources are left out" },
  "device-unnamed": { loses: true, why: "the source is left out" },
  "medication-resource": { loses: false, why: "its code is carried on the MedicationStatement; anything else it held is reported there as element-dropped" },
  "outside-window": { loses: true, why: "the fact is left out" },
  "over-400-days": { loses: true, why: "the fact is left out (the window is capped)" },
  "no-date": { loses: true, why: "the fact is left out" },
  "spans-days": { loses: true, why: "the fact is left out" },
  "no-value": { loses: true, why: "the resource is left out" },
  "value-type": { loses: true, why: "the fact is left out" },
  "bad-code": { loses: true, why: "the fact is left out" },
  "vital-sign-code": { loses: true, why: "the fact is left out" },
  "vital-sign-profile": { loses: true, why: "the reading is left out" },
  "value-and-components": { loses: true, why: "the reading is left out" },
  "component-dropped": { loses: true, why: "a component is dropped from the reading" },
  "profile-component": { loses: true, why: "the reading is left out" },
  "reserved-code": { loses: true, why: "the fact is left out" },
  "out-of-range": { loses: true, why: "the fact is left out" },
  "unit": { loses: true, why: "the fact is left out" },
  "precision": { loses: true, why: "the fact is left out" },
  "conflict": { loses: true, why: "the statements are left out" },
  "flow-unknown": { loses: true, why: "the fact is left out" },
  "limit": { loses: true, why: "facts over a model limit are left out" },
  "malformed": { loses: true, why: "the resource is left out" },
  // carried with a named change
  "time-dropped": { loses: true, why: "the time of day is lost" },
  "time-fraction": { loses: true, why: "the fraction of a second is lost" },
  "guide-code": { loses: false, why: "the guide's concept and the project's are the same concept under another system (opt-in); reported so the recoding is visible" },
  "period-to-day": { loses: false, why: "a Period of dates within one day is that day; its times, if any, are reported as time-dropped" },
  "period-clipped": { loses: true, why: "the days outside the window are lost" },
  "element-dropped": { loses: true, why: "the element is lost" },
  "extension-dropped": { loses: true, why: "the extension is lost" },
  "text-dropped": { loses: true, why: "the text is lost" },
  "coding-dropped": { loses: true, why: "the other codings are lost" },
  "category-dropped": { loses: true, why: "the category is lost" },
  "value-as-quantity": { loses: false, why: "the integer is carried as the same number with unit 1" },
  "rounded": { loses: true, why: "digits are lost" },
  "layer0-added": { loses: false, why: "the bleeding fact implied by the flow fact is added; nothing the input said is lost" },
  "device-attributed": { loses: false, why: "the card's source is named on a fact that did not name it; nothing the input said is lost" },
  "asserter": { loses: true, why: "who asserted the condition is lost" },
  "asserter-added": { loses: false, why: "the person is named as asserter where none was given; nothing the input said is lost" },
  "label-conflict": { loses: true, why: "the other displays are lost" },
  "label-dropped": { loses: true, why: "the display is lost" },
  "name-reduced": { loses: true, why: "other names or name parts are lost" },
  "birthdate-dropped": { loses: true, why: "the birth date is lost" },
  "onset-dropped": { loses: true, why: "the onset is lost" },
  "bundle-element": { loses: true, why: "the Bundle element is lost" },
  "bundle-type": { loses: true, why: "what kind of Bundle it was is lost" },
  "medication-inlined": { loses: false, why: "the Medication's code is carried; its other elements are reported as element-dropped" },
  "window-inferred": { loses: false, why: "the caller set the window; facts outside it are reported as outside-window" },
  "unit-assumed": { loses: false, why: "the unit string is read as the UCUM code it spells" },
  "subsetted-resource": { loses: true, why: "the resource itself says information was removed from it" },
  "time-spelling": { loses: false, why: "the same instant" },
  "unit-converted": { loses: false, why: "the same quantity" },
  "fixed-display-added": { loses: false, why: "the display is fixed by the code" },
  "label-added": { loses: false, why: "the concept's own label, written on every coding" },
  "subject-added": { loses: false, why: "the Bundle is about one person" },
  "patient-added": { loses: false, why: "the identity-free Patient asserts nothing" },
  "category-added": { loses: false, why: "R4 fixes the category for these codes" },
  "contained-patient": { loses: false, why: "the same Patient" },
  "reference-spelling": { loses: false, why: "the reference points at one entry; the card writes the entry's fullUrl" },
  "state-merged": { loses: false, why: "the same days in the same state" },
  "wrapped": { loses: false, why: "the same content" },
  "identity-left-out": { loses: true, why: "the name and birth date are not carried" },
};
/** Whether a note loses information (unknown reasons count as losing). */
export const loses = (reason: string) => LOSES[reason]?.loses ?? true;

export type Outcome = "exact" | "changed" | "excluded";
export interface Note { path: string; reason: string; detail?: string; /** Set in the report: this note loses information (LOSES). */ loss?: boolean }
export interface ResourceReport {
  /** Entry index; contained resources are "i.contained[j]". */
  at: string;
  resourceType: string;
  id?: string;
  outcome: Outcome;
  /** Where it went in the model (e.g. "bleeding day 4", "custom https://…|x"). */
  carried?: string;
  /** What the resource is about, for display without the input: its first code (Observation.code, the medication, Procedure.code, Condition.code). */
  code?: { system?: string; code?: string; display?: string; text?: string };
  /** Its date as written (effective, performed, onset; a Patient's birth date), YYYY-MM-DD or shorter. */
  date?: string;
  /** Some note on this resource loses information (LOSES): it is one of the reasons the card is reduced. */
  loss: boolean;
  notes: Note[];
}
export interface LiftReport {
  resources: ResourceReport[];
  bundle: Note[];
  /** Blocking notes the caller did not allow (lift refused). */
  blocked: (Note & { at: string })[];
  window: { start: string; end: string; days: number; from: "caller" | "facts" } | null;
  counts: { exact: number; changed: number; excluded: number };
  byReason: Record<string, number>;
  /** Anything was lost (a resource or a Bundle-level note with loss): the model is then `reduced`. */
  loses: boolean;
  /** How many resources lost something, and the losing reasons with the resources each touched. */
  losing: { resources: number; bundle: number; byReason: Record<string, number> };
}
export interface LiftOptions {
  /** Refuse on any change or exclusion (anything other than "exact" and the equivalence list). */
  strict?: boolean;
  /** Blocking reason groups the caller allows to be left out; "all" for every group. */
  allow?: AllowGroup[] | "all";
  /** Optional explicit date range to restrict dated facts (either `{ start, end }` or `{ start, days }`). Default: all dated facts, capped to the latest 10,000 days. */
  window?: { start: string; end: string } | { start: string; days: number };
  /** Reference (fullUrl or Type/id) of the Patient the card is about, when the Bundle holds several. */
  person?: string;
  /**
   * Read the Period Tracking guide's eight concepts (https://cycle.fhir.me/CodeSystem/cycle: menstrual-bleeding,
   * menstrual-flow, symptom, flow-none … flow-heavy) as the project's own, each recoding reported as `guide-code`.
   * Off by default: without it they are codes the model does not know as built-ins (custom series).
   */
  guideCodes?: boolean;
}
export interface LiftResult { ok: boolean; model: CycleLog | null; report: LiftReport; refusal?: string }

/* ------------------------------------------------------------------ */
/* Units                                                               */
/* ------------------------------------------------------------------ */

/** Exact UCUM conversions to a field's unit: factor as [numerator, denominator]. */
export const UNIT_FACTORS: Record<string, Record<string, [number, number]>> = {
  min: { min: [1, 1], h: [60, 1], s: [1, 60], d: [1440, 1] },
  mL: { mL: [1, 1], L: [1000, 1], l: [1000, 1], cL: [10, 1], dL: [100, 1], "cm3": [1, 1] },
  // into the units the R4 vital-signs profiles allow (VITAL_SIGN_PROFILES, UCUM_VITALS_COMMON)
  "/min": { "{beats}/min": [1, 1], "{beat}/min": [1, 1], "{breaths}/min": [1, 1], "{breath}/min": [1, 1], "1/min": [1, 1], "/s": [60, 1], "/h": [1, 60] },
  "%": { "1": [100, 1] },
  cm: { m: [100, 1], mm: [1, 10] },
  "[in_i]": { "[ft_i]": [12, 1] },
  kg: { mg: [1, 1000000], "[lb_av]": [45359237, 100000000] },
  g: { mg: [1, 1000], kg: [1000, 1], "[oz_av]": [28349523125, 1000000000] },
  "[lb_av]": { "[oz_av]": [1, 16] },
  "kg/m2": { "kg.m-2": [1, 1] },
  "mm[Hg]": { "cm[Hg]": [10, 1] },
};
/** The units a vital-sign code (or one of its components) may take, or null when any UCUM unit will do. */
function allowedUnits(code: ConceptKey, component?: ConceptKey): readonly string[] | null {
  const prof = VITAL_SIGN_PROFILES[code];
  if (!component) return prof?.units ?? null;
  return prof?.components?.[component] ?? (R4_VITAL_SIGN_CODES.has(code) ? UCUM_VITALS_COMMON : null);
}
/** A value in one of the allowed units: as given, or the first that converts exactly; null when none does. */
function intoAllowed(v: number, unit: string, allowed: readonly string[] | null): { v: number; unit: string } | null {
  if (!allowed || allowed.includes(unit)) return { v, unit };
  for (const a of allowed) { const x = convertExact(v, unit, a); if (x != null) return { v: x, unit: a }; }
  return null;
}
/** Convert v in `from` to `to`, or null when not exact to 6 decimals. */
export function convertExact(v: number, from: string, to: string): number | null {
  const f = UNIT_FACTORS[to]?.[from];
  if (from === to) return v;
  if (!f) return null;
  const x = (v * f[0]) / f[1];
  const r = Math.round(x * 1e6) / 1e6;
  return Math.abs(x - r) < 1e-9 ? r : null;
}
/**
 * Decimal places of a finite number, from its value, not its JSON spelling (1.50 and 1.5 both have
 * one): the digits of the shortest decimal that reads back as the same double. Exact up to the 15
 * significant digits the model holds; a tolerance would call 999999999.99 a whole number.
 */
export function decimals(v: number): number {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Math.abs(v)));
  if (!m) return 99;
  return Math.max(0, (m[2]?.length ?? 0) - (m[3] ? Number(m[3]) : 0));
}
/** Hundredths of a degree in the other unit, or null when not exact. */
function convertTemp(h: number, from: string, to: string): number | null {
  if (from === to) return h;
  if (from === "Cel" && to === "[degF]") return h % 5 === 0 ? (h * 9) / 5 + 3200 : null;
  if (from === "[degF]" && to === "Cel") return (h - 3200) % 9 === 0 ? ((h - 3200) * 5) / 9 : null;
  return null;
}

/* ------------------------------------------------------------------ */
/* References                                                          */
/* ------------------------------------------------------------------ */

interface Res { at: string; r: Json; fullUrl?: string; parent?: Res }

/**
 * Resolves references inside one Bundle. Conformant (R4's Bundle resolution, as the HL7 validator
 * applies it): the entry's exact fullUrl, a relative Type/id against the referring entry's RESTful
 * fullUrl base, or #id for a contained resource. Also resolved, as a spelling change
 * (`reference-spelling`): a relative Type/id from an entry without a RESTful base (urn:uuid,
 * resource:N), a version-specific Type/id/_history/n, or an absolute URL that is no entry's fullUrl,
 * when exactly one entry has that type and id.
 */
export class Resolver {
  private byUrl = new Map<string, Res>();
  private byTypeId = new Map<string, Res | null>(); // null: several entries share the type and id
  constructor(list: Res[]) {
    for (const x of list) {
      if (x.parent) continue;
      if (x.fullUrl) this.byUrl.set(x.fullUrl, x);
      if (x.r?.resourceType && typeof x.r.id === "string") { const k = `${x.r.resourceType}/${x.r.id}`; this.byTypeId.set(k, this.byTypeId.has(k) ? null : x); }
    }
    this.contained = new Map(list.filter((x) => x.parent).map((x) => [`${x.parent!.at}#${x.r.id}`, x]));
  }
  private contained: Map<string, Res>;
  /** The target and whether the reference's form conforms; null when it does not resolve. */
  lookup(ref: Json, from: Res): { hit: Res; conformant: boolean } | null {
    const s = typeof ref?.reference === "string" ? ref.reference : null;
    if (!s) return null;
    const top = from.parent ?? from;
    if (s.startsWith("#")) { const hit = this.contained.get(`${top.at}${s}`); return hit ? { hit, conformant: true } : null; }
    const exact = this.byUrl.get(s);
    if (exact) return { hit: exact, conformant: true };
    if (/^[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/.test(s)) {
      const base = /^(https?:\/\/.+\/)[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/.exec(top.fullUrl ?? "")?.[1];
      const restful = base ? this.byUrl.get(base + s) : undefined;
      if (restful) return { hit: restful, conformant: true };
    }
    const m = /(?:^|\/)([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[^/]+)?$/.exec(s);
    const hit = m ? this.byTypeId.get(`${m[1]}/${m[2]}`) : null;
    return hit ? { hit, conformant: false } : null;
  }
  resolve(ref: Json, from: Res): Res | null { return this.lookup(ref, from)?.hit ?? null; }
}
/** A Patient's identity: its content without id, meta and narrative (identical copies, e.g. contained in each fact, are one person). */
export const patientKey = (r: Json) => `pat:${JSON.stringify(sorted(Object.fromEntries(Object.entries(r).filter(([k]) => !["id", "meta", "text"].includes(k)))))}`;
function sorted(v: Json): Json {
  if (Array.isArray(v)) return v.map(sorted);
  if (!v || typeof v !== "object") return v;
  return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
}
/** A stable key for whatever a reference points at: the resolved resource (a Patient by its content), or the reference text itself. */
const refKey = (rs: Resolver, ref: Json, from: Res): string | null => {
  if (ref == null) return null;
  const hit = rs.resolve(ref, from);
  if (hit) return hit.r?.resourceType === "Patient" ? patientKey(hit.r) : `res:${hit.at}`;
  if (typeof ref.reference === "string") return `ref:${ref.reference.replace(/\/_history\/[^/]+$/, "")}`;
  if (ref.identifier) return `id:${ref.identifier.system ?? ""}|${ref.identifier.value ?? ""}`;
  return "ref:?";
};

/* ------------------------------------------------------------------ */
/* Candidates: what one resource contributes                           */
/* ------------------------------------------------------------------ */

type Cand =
  | { t: "bleeding"; date: string; time: string; v: boolean }
  | { t: "flow"; date: string; time: string; v: string }
  | { t: "one"; series: "pain" | "sleep" | "volume" | "pill" | CodedSeries; date: string; time: string; v: any }
  | { t: "set"; series: "symptoms"; date: string; time: string; v: ConceptKey }
  | { t: "bbt"; date: string; time: string; unit: string; v: number; excluded?: boolean; excludeReason?: ExcludeReason | ConceptKey }
  | { t: "skinTemp"; kind: "deviation" | "absolute"; date: string; time: string; unit: string; v: number; excluded?: boolean; excludeReason?: ExcludeReason | ConceptKey }
  | { t: "med"; date: string; time: string; code: ConceptKey; status: "taken" | "not-taken"; dose?: MedDose }
  | { t: "custom"; code: ConceptKey; valueType: "boolean" | "coded" | "quantity" | "components"; date: string; time: string; v: any; unit?: string }
  | { t: "interval"; code: ConceptKey; value: ConceptKey; start: string; end: string | null; day: boolean }
  | { t: "procedure"; code: ConceptKey; date: string; time: string }
  | { t: "condition"; code: ConceptKey; status: "active" | "resolved" | null; onset: string | null }
  | { t: "answer"; question: Question; date: string; time: string; v: string | number };

interface Item {
  res: Res;
  report: ResourceReport;
  cand?: Cand;
  /** Displays this resource's non-built-in codings offer: concept → display. */
  labels: [ConceptKey, string][];
  /** CodeableConcept.text labels this resource's non-built-in coded concepts offer: concept → text. */
  texts: [ConceptKey, string][];
  /** The resource carries the SUBSETTED tag. */
  subsetted?: boolean;
  /** JSON paths ("Observation.code.coding[0].system") the card carries; every other key must be covered by a note. */
  taken: Set<string>;
  /** Non-built-in codings that had no display (label-added if the concept has a display elsewhere). */
  unlabeled: { path: string; k: ConceptKey }[];
  /** Non-built-in coded CodeableConcepts that had no text (label-added if the concept has text elsewhere). */
  untexted: { path: string; k: ConceptKey }[];
}

const key = (c: { system: string; code: string }) => conceptKey(c.system, c.code);
const OBS_KEY = Object.fromEntries(Object.entries(OBS).map(([n, c]) => [key(c), n])) as Record<string, string>;
const QUESTION_OF = new Map<string, Question>(QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]));
const INTERVAL_CODES = new Set([key(OBS.contraception), key(OBS.pregnancy), key(OBS.lactation)]);
const FLOW_OF = new Map(Object.entries(FLOW_VALUE).map(([n, k]) => [k, n]));
const DT_RE = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** Elements every resource may carry that the equivalence list says do not matter. */
const IGNORED = new Set(["resourceType", "id", "meta", "text", "contained"]);

/* ------------------------------------------------------------------ */
/* lift                                                                */
/* ------------------------------------------------------------------ */

export function lift(input: Json, opt: LiftOptions = {}): LiftResult {
  const bundleNotes: Note[] = [];
  /** Bundle.meta.tag SUBSETTED (or the tag on a carried resource): the model's `reduced`. */
  let reducedTag = false;
  let bundle = input;
  if (bundle?.resourceType !== "Bundle") {
    if (typeof bundle?.resourceType !== "string") return refuse("not a FHIR resource", bundleNotes);
    bundle = { resourceType: "Bundle", type: "collection", entry: [{ resource: input }] };
    bundleNotes.push({ path: "", reason: "wrapped" });
  }
  // modifiers on the Bundle's own elements (Bundle.link, ...): every level, as in the R4 definitions
  walk(Object.fromEntries(Object.entries(bundle).filter(([k]) => k !== "entry")), "Bundle", (path, k) => { if (k === "modifierExtension") bundleNotes.push({ path, reason: "modifier-extension" }); });
  let exportedAt: string | null = null;
  for (const k of Object.keys(bundle)) {
    if (k === "resourceType" || k === "entry") continue;
    if (k === "type") { if (bundle.type !== "collection") bundleNotes.push({ path: "Bundle.type", reason: "bundle-type", detail: String(bundle.type) }); continue; }
    if (k === "timestamp") {
      const raw = bundle.timestamp;
      const dm = typeof raw === "string" ? DT_RE.exec(raw) : null;
      if (!dm || !isDate(dm[1]) || dm[1] < MIN_DATE || dm[1] > MAX_DATE || dm[2] == null) {
        bundleNotes.push({ path: "Bundle.timestamp", reason: "bundle-element", detail: String(raw) });
      } else {
        const t = timeOfDay(dm, (reason, detail) => bundleNotes.push({ path: "Bundle.timestamp", reason, detail }));
        if (t) exportedAt = `${dm[1]}T${t.time}`;
      }
      continue;
    }
    if (k === "meta") {
      if (takeSubsetted(bundle.meta)) reducedTag = true;
      for (const [mk, mv] of Object.entries(bundle.meta ?? {})) {
        if (mk === "tag") (mv as Json[]).forEach((t, i) => { if (!isSubsetted(t) || Object.keys(t).some((x) => !["system", "code", "display"].includes(x)) || (t.display != null && t.display !== "subsetted")) bundleNotes.push({ path: `Bundle.meta.tag[${i}]`, reason: "bundle-element" }); });
        else if (mk === "profile") (mv as Json[]).forEach((_u, i, list) => { if (!ownProfile(list, i, "bundle")) bundleNotes.push({ path: `Bundle.meta.profile[${i}]`, reason: "bundle-element" }); });
        else bundleNotes.push({ path: `Bundle.meta.${mk}`, reason: "bundle-element" });
      }
      continue;
    }
    if (k === "implicitRules") { bundleNotes.push({ path: "Bundle.implicitRules", reason: "modifier-extension" }); continue; }
    bundleNotes.push({ path: `Bundle.${k}`, reason: "bundle-element" });
  }

  // resources, with contained ones hoisted (their parent keeps the link)
  const list: Res[] = [];
  const entryNotes = new Map<string, Note[]>();
  (Array.isArray(bundle.entry) ? bundle.entry : []).forEach((e: Json, i: number) => {
    const en: Note[] = [];
    walk(Object.fromEntries(Object.entries(e ?? {}).filter(([k]) => k !== "resource" && k !== "modifierExtension")), "Bundle.entry", (path, k) => { if (k === "modifierExtension") en.push({ path, reason: "modifier-extension" }); });
    for (const k of Object.keys(e ?? {})) {
      if (k === "resource" || k === "fullUrl") continue;
      en.push({ path: `Bundle.entry.${k}`, reason: k === "modifierExtension" ? "modifier-extension" : "bundle-element" });
    }
    if (!e?.resource) { bundleNotes.push(...en.map((n) => ({ ...n, path: `entry[${i}].${n.path.slice(13)}` }))); return; }
    entryNotes.set(String(i), en);
    const top: Res = { at: String(i), r: e.resource, fullUrl: typeof e.fullUrl === "string" ? e.fullUrl : undefined };
    list.push(top);
    (Array.isArray(e.resource.contained) ? e.resource.contained : []).forEach((c: Json, j: number) => list.push({ at: `${i}.contained[${j}]`, r: c, parent: top }));
  });
  const rs = new Resolver(list);
  const items: Item[] = list.map((res) => ({ res, labels: [], texts: [], report: { at: res.at, resourceType: String(res.r?.resourceType), ...(typeof res.r?.id === "string" ? { id: res.r.id } : {}), outcome: "exact", loss: false, notes: [] }, taken: new Set<string>(), unlabeled: [], untexted: [] }));
  for (const it of items) it.report.notes.push(...(entryNotes.get(it.res.at) ?? []));

  // the person: the Patient (or unresolved subject) most facts are about
  const FACT_TYPES = new Set(["Observation", "MedicationStatement", "Procedure", "Condition"]);
  const subjectKey = (it: Item) => refKey(rs, it.res.r.subject, it.res);
  let person: string | null = null;
  if (opt.person) {
    const hit = rs.resolve({ reference: opt.person }, list[0] ?? { at: "", r: {} });
    person = hit ? (hit.r?.resourceType === "Patient" ? patientKey(hit.r) : `res:${hit.at}`) : `ref:${opt.person}`;
  } else {
    const counts = new Map<string, number>();
    for (const it of items) if (FACT_TYPES.has(it.res.r?.resourceType)) { const k = subjectKey(it); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
    const patients = items.filter((it) => it.res.r?.resourceType === "Patient").map((it) => patientKey(it.res.r));
    const ranked = [...counts.entries()].filter(([k]) => !k.startsWith("res:")).sort((a, b) => b[1] - a[1]);
    person = ranked[0]?.[0] ?? patients[0] ?? null;
  }
  const isPersonPatient = (it: Item) => it.res.r?.resourceType === "Patient" && patientKey(it.res.r) === person;
  const personRes = items.find(isPersonPatient) ?? null;

  // devices named by facts
  const deviceRefs = new Map<string, number>();
  for (const it of items) if (it.res.r?.resourceType === "Observation" && it.res.r.device) { const k = refKey(rs, it.res.r.device, it.res)!; deviceRefs.set(k, (deviceRefs.get(k) ?? 0) + 1); }
  const sourceKey = deviceRefs.size === 1 ? [...deviceRefs.keys()][0] : null;
  const deviceName = (r: Json): Json => {
    const names: Json[] = Array.isArray(r?.deviceName) ? r.deviceName : [];
    const n = names.find((x) => x?.type === "user-friendly-name" && typeof x.name === "string") ?? names.find((x) => typeof x?.name === "string");
    return n && !labelProblem(n.name) && [...n.name].length <= 64 ? n : null;
  };
  const sourceDevice = sourceKey?.startsWith("res:") ? items.find((it) => `res:${it.res.at}` === sourceKey && it.res.r.resourceType === "Device" && deviceName(it.res.r)) ?? null : null;

  /* ---- per resource ---- */
  for (const it of items) {
    const r = it.res.r, notes = it.report.notes;
    const note = (path: string, reason: string, detail?: string) => notes.push({ path, reason, ...(detail != null ? { detail } : {}) });
    const exclude = (reason: string, detail?: string, path = "") => { it.report.outcome = "excluded"; note(path, reason, detail); };
    if (!r || typeof r !== "object" || typeof r.resourceType !== "string") { exclude("malformed"); continue; }
    // modifiers anywhere, extensions anywhere
    walk(r, r.resourceType, (path, k) => {
      if (k === "modifierExtension") note(path, "modifier-extension");
      else if (k === "extension") note(path, "extension-dropped");
    }, true);
    if (r.implicitRules != null) note(`${r.resourceType}.implicitRules`, "modifier-extension");
    take(it, `${r.resourceType}.resourceType`, `${r.resourceType}.id`, `${r.resourceType}.contained`);
    if (r.meta) {
      (Array.isArray(r.meta.tag) ? r.meta.tag : []).forEach((t: Json, i: number) => { if (isSubsetted(t)) { notes.push({ path: `${r.resourceType}.meta.tag[${i}]`, reason: "subsetted-resource" }); it.subsetted = true; } });
      (Array.isArray(r.meta.profile) ? r.meta.profile : []).forEach((_u: Json, i: number, list: Json[]) => { if (ownProfile(list, i, profileNameOf(r))) take(it, `${r.resourceType}.meta.profile[${i}]`); });
    }
    describeInto(it.report, r);
    if (it.res.parent && r.resourceType === "Patient") note("", "contained-patient");
    if (r.status === "entered-in-error") note(`${r.resourceType}.status`, "entered-in-error");
    const rt = r.resourceType;
    if (rt === "Patient") { patient(it, isPersonPatient(it)); if (isPersonPatient(it) && it !== personRes) it.report.carried = "patient (the same person as another Patient entry)"; continue; }
    if (rt === "Device") { device(it); continue; }
    if (rt === "Medication") { exclude("medication-resource"); continue; }
    if (!FACT_TYPES.has(rt)) { exclude("no-place", rt); continue; }
    // subject
    const sk = subjectKey(it);
    if (r.subject && sk !== person) note(`${rt}.subject`, "other-subject", r.subject.reference ?? JSON.stringify(r.subject));
    else if (r.subject) takeRef(rs, it, `${rt}.subject.reference`, r.subject);
    else if (personRes) note(`${rt}.subject`, "subject-added");
    if (rt === "Observation") observation(it);
    else if (rt === "MedicationStatement") medicationStatement(it);
    else if (rt === "Procedure") procedure(it);
    else condition(it);
  }

  function patient(it: Item, isPerson: boolean) {
    const r = it.res.r, notes = it.report.notes;
    if (!isPerson) {
      if (personRes || person) { it.report.outcome = "excluded"; notes.push({ path: "", reason: "second-patient" }); return; }
    }
    for (const k of Object.keys(r)) {
      if (IGNORED.has(k) || k === "name" || k === "birthDate" || k === "extension" || k === "modifierExtension" || k === "implicitRules") continue;
      if (k === "active" || k.startsWith("deceased") || k === "link") { notes.push({ path: `Patient.${k}`, reason: "patient-modifier", detail: JSON.stringify(r[k]) }); continue; }
      notes.push({ path: `Patient.${k}`, reason: "element-dropped" });
    }
    if (Object.keys(r).every((k) => k === "resourceType" || k === "meta")) notes.push({ path: "Patient", reason: "patient-added", detail: "an empty Patient" });
    (Array.isArray(r.name) ? r.name : []).forEach((n: Json, i: number) => { if (n?.use != null) notes.push({ path: `Patient.name[${i}].use`, reason: "name-use", detail: String(n.use) }); });
  }

  function device(it: Item) {
    const r = it.res.r, notes = it.report.notes;
    if (it !== sourceDevice) {
      it.report.outcome = "excluded";
      const named = deviceRefs.has(`res:${it.res.at}`);
      notes.push({ path: "", reason: !named ? "unreferenced-device" : deviceRefs.size > 1 ? "several-devices" : "device-unnamed" });
      return;
    }
    const names: Json[] = r.deviceName;
    const name = deviceName(r);
    const ni = names.indexOf(name);
    take(it, `Device.deviceName[${ni}].name`);
    if (name.type === "user-friendly-name") take(it, `Device.deviceName[${ni}].type`);
    if (Array.isArray(r.version) && typeof r.version[0]?.value === "string") take(it, "Device.version[0].value");
    if (name.type !== "user-friendly-name") notes.push({ path: "Device.deviceName.type", reason: "element-dropped", detail: String(name.type) });
    if (names.length > 1) notes.push({ path: "Device.deviceName", reason: "element-dropped", detail: `${names.length - 1} other names` });
    for (const k of Object.keys(r)) {
      if (IGNORED.has(k) || k === "deviceName" || k === "version" || k === "extension" || k === "modifierExtension" || k === "implicitRules") continue;
      if (k === "status") { if (r.status !== "entered-in-error") notes.push({ path: "Device.status", reason: "device-status", detail: String(r.status) }); continue; }
      notes.push({ path: `Device.${k}`, reason: "element-dropped" });
    }
    const vs: Json[] = Array.isArray(r.version) ? r.version : [];
    if (vs.length > 1 || vs.some((v) => Object.keys(v).some((k) => k !== "value"))) notes.push({ path: "Device.version", reason: "element-dropped" });
  }

  /** Concept from a CodeableConcept: the first coding `prefer` likes, else the first valid one, else text-only `{ text }`. Records display and text for non-built-in escapes. */
  function concept(it: Item, cc: Json, path: string, prefer: (k: ConceptKey) => boolean = (k) => BUILTIN_CONCEPTS.has(k) || k in OBS_KEY): ConceptKey | null {
    if (!cc || typeof cc !== "object" || Array.isArray(cc)) return null;
    const codings: Json[] = Array.isArray(cc.coding) ? cc.coding : [];
    const valid: { k: ConceptKey; c: Json; raw: Json }[] = [];
    for (const raw of codings) {
      let c = raw;
      if (typeof c?.system !== "string" || typeof c?.code !== "string") continue;
      let k = conceptKey(c.system, c.code);
      if (opt.guideCodes && c.system === GUIDE_SYSTEM && GUIDE_CODES.has(c.code)) {
        k = conceptKey(SYS.proposed, c.code);
        it.report.notes.push({ path: `${path}.coding[${codings.indexOf(raw)}].system`, reason: "guide-code", detail: `${c.code}` });
        c = { ...c, system: SYS.proposed };
      }
      if (!conceptProblem(k)) valid.push({ k, c, raw });
    }
    if (!valid.length) {
      // Text-only CodeableConcept: { text }
      if (typeof cc.text === "string" && !labelProblem(cc.text)) {
        if (codings.length) {
          codings.forEach((_c, i) => it.report.notes.push({ path: `${path}.coding[${i}]`, reason: "coding-dropped", detail: "unusable coding" }));
        }
        for (const k of Object.keys(cc)) if (k !== "coding" && k !== "text" && k !== "extension") it.report.notes.push({ path: `${path}.${k}`, reason: "element-dropped" });
        take(it, `${path}.text`);
        return textOnlyKey(cc.text);
      }
      return null;
    }
    const pick = valid.find((v) => prefer(v.k)) ?? valid[0];
    const j = codings.indexOf(pick.raw);
    codings.forEach((_c, i) => { if (i !== j) it.report.notes.push({ path: `${path}.coding[${i}]`, reason: "coding-dropped", detail: `${codings.length - 1} of ${codings.length} codings` }); });
    for (const k of Object.keys(cc)) if (k !== "coding" && k !== "text" && k !== "extension") it.report.notes.push({ path: `${path}.${k}`, reason: "element-dropped" });
    const cp = `${path}.coding[${j}]`;
    take(it, `${cp}.system`, `${cp}.code`);
    const d = pick.c.display;
    const fixed = path === "Observation.code" ? FIXED_DISPLAY.get(pick.k) : undefined;
    if (fixed != null) {
      // the decoder writes this display: identical is nothing, absent is spelling, anything else is the sender's wording (a loss)
      if (d === fixed) take(it, `${cp}.display`);
      else if (d == null) it.report.notes.push({ path: `${cp}.display`, reason: "fixed-display-added" });
      if (cc.text != null) it.report.notes.push({ path: `${path}.text`, reason: "text-dropped" });
    } else if (isBuiltinDisplayKey(pick.k)) {
      if (cc.text != null) it.report.notes.push({ path: `${path}.text`, reason: "text-dropped" });
    } else {
      if (typeof d === "string") {
        if (labelProblem(d)) it.report.notes.push({ path: `${cp}.display`, reason: "label-dropped" });
        else { it.labels.push([pick.k, d]); take(it, `${cp}.display`); }
      } else if (d != null) {
        it.report.notes.push({ path: `${cp}.display`, reason: "label-dropped" });
      } else {
        it.unlabeled.push({ path: cp, k: pick.k });
      }
      if (typeof cc.text === "string") {
        if (labelProblem(cc.text)) it.report.notes.push({ path: `${path}.text`, reason: "text-dropped" });
        else { it.texts.push([pick.k, cc.text]); take(it, `${path}.text`); }
      } else if (cc.text != null) {
        it.report.notes.push({ path: `${path}.text`, reason: "text-dropped" });
      } else {
        it.untexted.push({ path, k: pick.k });
      }
    }
    return pick.k;
  }

  /** Day and time of an effective[x]-like value. */
  /**
   * Day and time of an effective[x]-like value. `time` is the model's TimeOfDay ("" when none),
   * `ord` the instant in ms for ordering facts of one day. Z is +00:00 and zero fractional
   * seconds are nothing (E9); a non-zero fraction, a missing offset or an offset the model
   * cannot hold are named.
   */
  function when(it: Item, r: Json, prefix: "effective" | "performed", path: string): { date: string; time: string; ord: number | null } | null {
    const notes = it.report.notes;
    const key = r[`${prefix}DateTime`] != null ? `${prefix}DateTime` : "effectiveInstant";
    const dt = r[`${prefix}DateTime`] ?? (prefix === "effective" ? r.effectiveInstant : undefined);
    if (typeof dt === "string") {
      const m = DT_RE.exec(dt);
      if (!m || !isDate(m[1])) return null;
      const t = timeOfDay(m, (reason, detail) => notes.push({ path: `${r.resourceType}.${key}`, reason, detail }));
      take(it, `${r.resourceType}.${key}`);
      return { date: m[1], time: t?.time ?? "", ord: t?.ord ?? null };
    }
    const p = r[`${prefix}Period`];
    if (p && typeof p.start === "string" && typeof p.end === "string") {
      const a = DT_RE.exec(p.start), b = DT_RE.exec(p.end);
      if (!a || !b || !isDate(a[1]) || a[1] !== b[1]) return null;
      notes.push({ path: `${path}Period`, reason: "period-to-day" });
      take(it, `${path}Period.start`, `${path}Period.end`);
      if (p.start.length > 10 || p.end.length > 10) notes.push({ path: `${path}Period`, reason: "time-dropped", detail: "a Period within the day: the model holds a time, not a span" });
      return { date: a[1], time: "", ord: null };
    }
    return null;
  }

  function observation(it: Item) {
    const r = it.res.r, notes = it.report.notes;
    const note = (path: string, reason: string, detail?: string) => notes.push({ path, reason, ...(detail != null ? { detail } : {}) });
    const exclude = (reason: string, detail?: string) => { it.report.outcome = "excluded"; note("", reason, detail); };
    if (r.status === "amended" || r.status === "corrected") note("Observation.status", "status-amended", r.status);
    else if (r.status !== "final" && r.status !== "entered-in-error") note("Observation.status", "status-not-final", String(r.status));
    if (r.dataAbsentReason) note("Observation.dataAbsentReason", "data-absent");
    if (r.focus) note("Observation.focus", "focus");
    if (r.valueQuantity?.comparator) note("Observation.valueQuantity.comparator", "comparator", r.valueQuantity.comparator);
    (Array.isArray(r.component) ? r.component : []).forEach((c: Json, j: number) => {
      if (c?.valueQuantity?.comparator) note(`Observation.component[${j}].valueQuantity.comparator`, "comparator", c.valueQuantity.comparator);
      if (c?.dataAbsentReason) note(`Observation.component[${j}].dataAbsentReason`, "data-absent");
    });
    const code = concept(it, r.code, "Observation.code", (k) => k in OBS_KEY || QUESTION_OF.has(k));
    if (!code) return exclude("bad-code", "Observation.code");
    const name = OBS_KEY[code];
    if (r.status === "final") take(it, "Observation.status");
    const handled = new Set([...IGNORED, "status", "code", "subject", "effectiveDateTime", "effectivePeriod", "effectiveInstant", "valueBoolean", "valueCodeableConcept",
      "valueQuantity", "valueInteger", "device", "extension", "modifierExtension", "implicitRules", "dataAbsentReason", "focus", "component", "category"]);
    for (const k of Object.keys(r)) if (!handled.has(k)) note(`Observation.${k}`, "element-dropped");
    // category: vital-signs on R4 vital-sign codes (including 8310-5) is what toBundle writes (E10); anything else is dropped
    const cats: Json[] = Array.isArray(r.category) ? r.category : [];
    const vital = (c: Json) => c?.coding?.length === 1 && c.coding[0].system === VITAL_SIGNS.system && c.coding[0].code === VITAL_SIGNS.code && !c.text;
    const isVital = !name && R4_VITAL_SIGN_CODES.has(code);
    if (cats.length && !(isVital && cats.length === 1 && vital(cats[0]))) note("Observation.category", "category-dropped");
    else if (cats.length) {
      take(it, "Observation.category[0].coding[0].system", "Observation.category[0].coding[0].code");
      if (cats[0].coding[0].display === VITAL_SIGNS.display) take(it, "Observation.category[0].coding[0].display");
      else if (cats[0].coding[0].display == null) note("Observation.category[0].coding[0].display", "fixed-display-added");
    } else if (isVital) note("Observation.category", "category-added");
    // device
    if (r.device) {
      const dk = refKey(rs, r.device, it.res);
      if (!sourceDevice || dk !== sourceKey) note("Observation.device", "element-dropped", "device not carried");
      else takeRef(rs, it, "Observation.device.reference", r.device);
    } else if (sourceDevice) note("Observation.device", "device-attributed");
    const hasValue = Object.keys(r).some((k) => k.startsWith("value"));
    const isTemp = name === "bbt" || name === "skinTempDeviation" || name === "skinTempAbsolute";
    const readingWithComponents = Array.isArray(r.component) && r.component.length && !name && !QUESTION_OF.has(code) && !hasValue;
    if (r.component && !isTemp && !readingWithComponents) {
      if (!name && VITAL_SIGN_PROFILES[code]?.components) return exclude("value-and-components", code);
      note("Observation.component", "element-dropped");
    }

    // a reading with components and no value of its own: a custom components series
    if (readingWithComponents) {
      if (r.effectivePeriod && String(r.effectivePeriod.start ?? "").slice(0, 10) !== String(r.effectivePeriod.end ?? "").slice(0, 10)) return exclude("spans-days");
      const prof = VITAL_SIGN_PROFILES[code];
      if (prof?.units) return exclude("vital-sign-profile", `${code} is a quantity in ${prof.units.join(" or ")}`);
      const w = when(it, r, "effective", "Observation.effective");
      if (!w) return exclude("no-date");
      const comps: { code: ConceptKey; valueType: "boolean" | "coded" | "quantity"; v: any; unit?: string }[] = [];
      let lost = false;
      for (const [j, c] of (r.component as Json[]).entries()) {
        const path = `Observation.component[${j}]`;
        const kc = concept(it, c?.code, `${path}.code`);
        const drop = (detail: string) => {
          note(path, prof?.components && kc && prof.components[kc] ? "profile-component" : "component-dropped", detail);
          if (prof?.components && kc && prof.components[kc]) lost = true;
        };
        if (!kc) { drop("no code the model can carry"); continue; }
        for (const k of Object.keys(c)) if (!["code", "valueBoolean", "valueCodeableConcept", "valueQuantity", "valueInteger", "extension", "modifierExtension", "dataAbsentReason", "id"].includes(k)) note(`${path}.${k}`, "element-dropped");
        if (c.dataAbsentReason) continue; // blocking (data-absent); when allowed the reading is left out
        take(it, `${path}.valueBoolean`, `${path}.valueInteger`, `${path}.valueQuantity.value`, `${path}.valueQuantity.system`, `${path}.valueQuantity.code`);
        if (c.valueQuantity && c.valueQuantity.unit === c.valueQuantity.code) take(it, `${path}.valueQuantity.unit`);
        if (typeof c.valueBoolean === "boolean") comps.push({ code: kc, valueType: "boolean", v: c.valueBoolean });
        else if (c.valueCodeableConcept) {
          const v = concept(it, c.valueCodeableConcept, `${path}.valueCodeableConcept`, (k) => BUILTIN_CONCEPTS.has(k));
          if (!v) { drop("a coded value without a carried coding"); continue; }
          comps.push({ code: kc, valueType: "coded", v });
        } else if (c.valueQuantity || Number.isInteger(c.valueInteger)) {
          const q = c.valueQuantity ?? { value: c.valueInteger, system: SYS.ucum, code: "1" };
          if (c.valueInteger != null) note(`${path}.valueInteger`, "value-as-quantity");
          const unit = q.system === SYS.ucum && typeof q.code === "string" ? q.code : q.system == null && q.code == null && typeof q.unit === "string" && /^[\x21-\x7e]+$/.test(q.unit) ? q.unit : null;
          if (typeof q.value !== "number" || !Number.isFinite(q.value) || !unit) { drop("a quantity without a value or a UCUM unit"); continue; }
          if (unit !== q.code) { note(`${path}.valueQuantity`, "unit-assumed", unit); take(it, `${path}.valueQuantity.unit`); }
          const into = intoAllowed(q.value, unit, allowedUnits(code, kc));
          if (!into) { drop(`${unit} is not a unit the vital-signs profile allows here and does not convert exactly`); continue; }
          if (into.unit !== unit) note(`${path}.valueQuantity`, "unit-converted", `${unit} → ${into.unit}`);
          if (decimals(into.v) > LIMITS.quantityMaxScale) { drop(`${into.v} has more than ${LIMITS.quantityMaxScale} decimals`); continue; }
          comps.push({ code: kc, valueType: "quantity", v: into.v, unit: into.unit });
        } else drop(Object.keys(c).find((k) => k.startsWith("value")) ?? "no value");
      }
      if (lost) return exclude("profile-component", "a profiled component could not be carried");
      if (new Set(comps.map((c) => c.code)).size !== comps.length) return exclude("malformed", "the same component twice in one reading");
      if (comps.length > LIMITS.maxComponents) return exclude("limit", `${comps.length} components (the model holds ${LIMITS.maxComponents})`);
      if (!comps.length) return exclude("no-value", "no component the model can carry");
      it.cand = { t: "custom", code, valueType: "components", date: w.date, time: w.time, v: comps, ord: w.ord } as any;
      it.report.carried = `custom ${code}`;
      return;
    }

    // value
    let value: { kind: "boolean"; v: boolean } | { kind: "coded"; v: ConceptKey } | { kind: "quantity"; v: number; unit: string } | null = null;
    take(it, "Observation.valueBoolean", "Observation.valueInteger", "Observation.valueQuantity.value", "Observation.valueQuantity.system", "Observation.valueQuantity.code");
    if (r.valueQuantity && r.valueQuantity.unit === r.valueQuantity.code) take(it, "Observation.valueQuantity.unit");
    if (typeof r.valueBoolean === "boolean") value = { kind: "boolean", v: r.valueBoolean };
    else if (r.valueCodeableConcept) {
      const prefer = (k: ConceptKey) => BUILTIN_CONCEPTS.has(k);
      const v = concept(it, r.valueCodeableConcept, "Observation.valueCodeableConcept", prefer);
      if (!v) return exclude("bad-code", "Observation.valueCodeableConcept");
      value = { kind: "coded", v };
    } else if (r.valueQuantity) {
      const q = r.valueQuantity;
      if (typeof q.value !== "number" || !Number.isFinite(q.value)) return exclude("no-value");
      let unit: string | null = null;
      if (q.system === SYS.ucum && typeof q.code === "string") unit = q.code;
      else if (q.system == null && q.code == null && typeof q.unit === "string" && /^[\x21-\x7e]+$/.test(q.unit)) { unit = q.unit; note("Observation.valueQuantity", "unit-assumed", q.unit); take(it, "Observation.valueQuantity.unit"); }
      if (!unit) return exclude("unit", JSON.stringify({ system: q.system, code: q.code, unit: q.unit }));
      for (const k of Object.keys(q)) if (!["value", "unit", "system", "code", "comparator", "extension"].includes(k)) note(`Observation.valueQuantity.${k}`, "element-dropped");
      value = { kind: "quantity", v: q.value, unit };
    } else if (Number.isInteger(r.valueInteger)) {
      value = { kind: "quantity", v: r.valueInteger, unit: "1" };
    } else if (Object.keys(r).some((k) => k.startsWith("value"))) return exclude("value-type", Object.keys(r).find((k) => k.startsWith("value")));

    // intervals: a Period over days, or a built-in interval code on a day
    const p = r.effectivePeriod;
    const multiDay = p && (typeof p.start === "string" && (typeof p.end !== "string" || String(p.end).slice(0, 10) !== String(p.start).slice(0, 10)));
    // a coded state over a Period of dates is an interval, one day included (the decoder writes a one-day interval so)
    const datePeriod = p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.start)) && (p.end == null || /^\d{4}-\d{2}-\d{2}$/.test(String(p.end)));
    if (INTERVAL_CODES.has(code) || ((multiDay || datePeriod) && value?.kind === "coded" && !RESERVED_SERIES_CODES.has(code))) {
      if (value?.kind !== "coded") return exclude(value ? "value-type" : "no-value");
      if (R4_VITAL_SIGN_CODES.has(code)) return exclude("vital-sign-code", code);
      let start: string | null = null, end: string | null = null;
      if (p) {
        take(it, "Observation.effectivePeriod.start", "Observation.effectivePeriod.end");
        start = isDate(String(p.start).slice(0, 10)) ? p.start.slice(0, 10) : null;
        end = typeof p.end === "string" && isDate(p.end.slice(0, 10)) ? p.end.slice(0, 10) : null;
        if (String(p.start).length > 10 || String(p.end ?? "").length > 10) note("Observation.effectivePeriod", "time-dropped");
      } else {
        const w = when(it, r, "effective", "Observation.effective");
        if (w) { start = end = w.date; if (w.time) note("Observation.effectiveDateTime", "time-dropped", "a state over days carries no time"); }
      }
      if (!start) return exclude("no-date");
      it.cand = { t: "interval", code, value: value.v, start, end, day: !p };
      it.report.carried = `interval ${code}`;
      return;
    }
    if (multiDay) return exclude("spans-days");
    const w = when(it, r, "effective", "Observation.effective");
    if (!w) return exclude("no-date");
    if (!value) return exclude("no-value");
    const timeNote = () => {};
    const base = { date: w.date, time: w.time, ord: w.ord };

    const question = QUESTION_OF.get(code);
    if (question) {
      if (isCodedQuestion(question)) {
        if (value.kind !== "coded") return exclude("value-type");
        const v = answerNames(question).find((a) => answerKey(question, a) === value!.v) ?? value.v;
        it.cand = { t: "answer", question, ...base, v };
      } else {
        const unit = (QUESTIONS[question] as any).unit, range = (QUESTIONS[question] as any).range;
        if (value.kind !== "quantity") return exclude("value-type");
        if (value.unit !== unit) return exclude("unit", value.unit);
        if (!Number.isInteger(value.v) || value.v < range[0] || value.v > range[1]) return exclude("out-of-range", String(value.v));
        it.cand = { t: "answer", question, ...base, v: value.v };
      }
      timeNote();
      it.report.carried = `answer ${question}`;
      return;
    }
    if (name === "bleeding") {
      if (value.kind !== "boolean") return exclude("value-type");
      it.cand = { t: "bleeding", ...base, v: value.v };
    } else if (name === "flow") {
      if (value.kind !== "coded") return exclude("value-type");
      const f = FLOW_OF.get(value.v);
      if (!f) return exclude("flow-unknown", value.v);
      it.cand = { t: "flow", ...base, v: f };
    } else if (name === "pain" || name === "sleep" || name === "volume") {
      if (value.kind !== "quantity") return exclude("value-type");
      const unit = name === "pain" ? "{score}" : name === "sleep" ? "min" : "mL";
      let v: number | null = value.v;
      if (value.unit !== unit) {
        if (name === "pain" && (value.unit === "1" || value.unit === "{#}")) note("Observation.valueQuantity", "unit-assumed", value.unit);
        else { v = convertExact(value.v, value.unit, unit); if (v == null) return exclude("unit", value.unit); note("Observation.valueQuantity", "unit-converted", `${value.unit} → ${unit}`); }
      }
      if (!Number.isInteger(v)) {
        if (name === "pain") return exclude("precision", String(v));
        note("Observation.valueQuantity.value", "rounded", `${v} → ${Math.round(v!)}`);
        v = Math.round(v!);
      }
      const max = name === "pain" ? 10 : name === "sleep" ? 1440 : 500;
      if (v! < 0 || v! > max) return exclude("out-of-range", String(v));
      it.cand = { t: "one", series: name, ...base, v };
    } else if (name === "symptom") {
      if (value.kind !== "coded") return exclude("value-type");
      it.cand = { t: "set", series: "symptoms", ...base, v: value.v };
    } else if (name === "pill") {
      if (value.kind !== "boolean") return exclude("value-type");
      it.cand = { t: "one", series: "pill", ...base, v: value.v ? "taken" : "missed" };
    } else if ((CODED_SERIES as string[]).includes(name)) {
      if (value.kind !== "coded") return exclude("value-type");
      it.cand = { t: "one", series: name as CodedSeries, ...base, v: value.v };
    } else if (name === "bbt" || name === "skinTempDeviation" || name === "skinTempAbsolute") {
      if (value.kind !== "quantity") return exclude("value-type");
      if (value.unit !== "Cel" && value.unit !== "[degF]") return exclude("unit", value.unit);
      const exactH = toHundredths(value.v);
      let h: number;
      if (exactH == null) {
        h = Math.round(value.v * 100);
        note("Observation.valueQuantity.value", "rounded", `${value.v} → ${fromHundredths(h)}`);
      } else h = exactH;
      // Optional disturbance/exclusion components
      let excluded = false;
      let excludeReason: ExcludeReason | ConceptKey | undefined;
      const exKey = key(EXCLUDED_COMP), reasonKey = key(EXCLUDE_REASON_COMP);
      if (Array.isArray(r.component)) {
        let rawReason: ConceptKey | null = null;
        for (const [j, c] of (r.component as Json[]).entries()) {
          const path = `Observation.component[${j}]`;
          const kc = concept(it, c?.code, `${path}.code`);
          if (kc === exKey && c?.valueBoolean === true) {
            excluded = true;
            take(it, `${path}.valueBoolean`);
            for (const k of Object.keys(c)) if (!["code", "valueBoolean", "extension", "modifierExtension", "id"].includes(k)) note(`${path}.${k}`, "element-dropped");
          } else if (kc === reasonKey && c?.valueCodeableConcept) {
            const rv = concept(it, c.valueCodeableConcept, `${path}.valueCodeableConcept`, (k) => EXCLUDE_REASON_BY_KEY.has(k));
            if (rv) rawReason = rv;
            else note(`${path}.valueCodeableConcept`, "element-dropped", "exclusion reason coding");
            for (const k of Object.keys(c)) if (!["code", "valueCodeableConcept", "extension", "modifierExtension", "id"].includes(k)) note(`${path}.${k}`, "element-dropped");
          } else {
            note(path, "element-dropped");
          }
        }
        if (rawReason) {
          if (excluded) excludeReason = (EXCLUDE_REASON_BY_KEY.get(rawReason) ?? rawReason) as ExcludeReason | ConceptKey;
          else note("Observation.component", "element-dropped", "exclusion reason without reading-excluded = true");
        }
      }
      const exFields = excluded ? { excluded: true, ...(excludeReason ? { excludeReason } : {}) } : {};
      if (name === "bbt") {
        const [lo, hi] = BBT_RANGE[value.unit];
        if (h < Math.round(lo * 100) || h > Math.round(hi * 100)) return exclude("out-of-range", String(value.v));
        it.cand = { t: "bbt", ...base, unit: value.unit, v: h, ...exFields };
        it.report.carried = "bbt";
        return; // time handled when the series is assembled
      }
      const kind = name === "skinTempDeviation" ? "deviation" : "absolute";
      const [lo, hi] = SKIN_TEMP_RANGE[kind][value.unit];
      if (h < Math.round(lo * 100) || h > Math.round(hi * 100)) return exclude("out-of-range", String(value.v));
      it.cand = { t: "skinTemp", kind, ...base, unit: value.unit, v: h, ...exFields };
    } else if (name) {
      return exclude("reserved-code", code);
    } else {
      const prof = VITAL_SIGN_PROFILES[code];
      if (prof?.components) return exclude("vital-sign-profile", `${code} is a reading with components (${Object.keys(prof.components).join(", ")})`);
      if (prof?.units && value.kind !== "quantity") return exclude("vital-sign-profile", `${code} is a quantity in ${prof.units.join(" or ")}`);
      if (r.valueInteger != null) note("Observation.valueInteger", "value-as-quantity");
      if (value.kind === "quantity" && (!/^[\x21-\x7e]+$/.test(value.unit) || value.unit.length > LIMITS.unitMaxChars)) return exclude("unit", value.unit);
      if (value.kind === "quantity") {
        const into = intoAllowed(value.v, value.unit, prof?.units ?? null);
        if (!into) return exclude("unit", `${value.unit}: ${code} takes ${prof!.units!.join(" or ")}, and ${value.unit} does not convert exactly`);
        if (into.unit !== value.unit) note("Observation.valueQuantity", "unit-converted", `${value.unit} → ${into.unit}`);
        value = { kind: "quantity", v: into.v, unit: into.unit };
      }
      it.cand = { t: "custom", code, valueType: value.kind, ...base, v: value.v, ...(value.kind === "quantity" ? { unit: value.unit } : {}) };
    }
    timeNote();
    it.report.carried ??= name ?? `custom ${code}`;
  }

  function medicationStatement(it: Item) {
    const r = it.res.r, notes = it.report.notes;
    const exclude = (reason: string, detail?: string) => { it.report.outcome = "excluded"; notes.push({ path: "", reason, ...(detail ? { detail } : {}) }); };
    let status: "taken" | "not-taken" | null = null;
    if (r.status === "completed") status = "taken";
    else if (r.status === "not-taken") status = "not-taken";
    else if (r.status !== "entered-in-error") notes.push({ path: "MedicationStatement.status", reason: "status-not-final", detail: String(r.status) });
    const handled = new Set([...IGNORED, "status", "subject", "medicationCodeableConcept", "medicationReference", "effectiveDateTime", "effectivePeriod", "dosage", "extension", "modifierExtension", "implicitRules"]);
    for (const k of Object.keys(r)) if (!handled.has(k)) notes.push({ path: `MedicationStatement.${k}`, reason: "element-dropped" });
    if (r.status === "completed" || r.status === "not-taken") take(it, "MedicationStatement.status");
    // Optional exact dose: dosage[0].doseAndRate[0].doseQuantity
    let dose: MedDose | undefined;
    if (Array.isArray(r.dosage) && r.dosage.length) {
      if (r.dosage.length > 1) notes.push({ path: "MedicationStatement.dosage", reason: "element-dropped", detail: "additional dosage entries" });
      const d0 = r.dosage[0];
      if (d0 && typeof d0 === "object") {
        for (const k of Object.keys(d0)) if (!["doseAndRate", "extension", "modifierExtension", "id"].includes(k)) notes.push({ path: `MedicationStatement.dosage[0].${k}`, reason: "element-dropped" });
        const dar = Array.isArray(d0.doseAndRate) ? d0.doseAndRate : [];
        if (dar.length > 1) notes.push({ path: "MedicationStatement.dosage[0].doseAndRate", reason: "element-dropped", detail: "additional doseAndRate entries" });
        const dr0 = dar[0];
        if (dr0 && typeof dr0 === "object") {
          for (const k of Object.keys(dr0)) if (!["doseQuantity", "extension", "modifierExtension", "id"].includes(k)) notes.push({ path: `MedicationStatement.dosage[0].doseAndRate[0].${k}`, reason: "element-dropped" });
          const q = dr0.doseQuantity;
          if (q && typeof q === "object") {
            const qp = "MedicationStatement.dosage[0].doseAndRate[0].doseQuantity";
            if (q.comparator) notes.push({ path: `${qp}.comparator`, reason: "comparator", detail: q.comparator });
            for (const k of Object.keys(q)) if (!["value", "unit", "system", "code", "comparator", "extension", "id"].includes(k)) notes.push({ path: `${qp}.${k}`, reason: "element-dropped" });
            const unit = q.system === SYS.ucum && typeof q.code === "string" ? q.code : q.system == null && q.code == null && typeof q.unit === "string" && /^[\x21-\x7e]+$/.test(q.unit) ? q.unit : null;
            if (typeof q.value === "number" && Number.isFinite(q.value) && q.value > 0 && q.value < LIMITS.quantityLimit && unit && /^[\x21-\x7e]+$/.test(unit) && unit.length <= LIMITS.unitMaxChars) {
              const dp = decimalParts(q.value, LIMITS.quantityMaxScale);
              if (dp) {
                dose = { value: fromDecimalParts(dp.int, dp.scale), unit };
                take(it, `${qp}.value`, `${qp}.system`, `${qp}.code`);
                if (q.unit === q.code) take(it, `${qp}.unit`);
                else if (unit !== q.code) { notes.push({ path: qp, reason: "unit-assumed", detail: unit }); take(it, `${qp}.unit`); }
              } else notes.push({ path: `${qp}.value`, reason: "element-dropped", detail: "dose has more than 6 decimals" });
            } else if (!q.comparator) {
              notes.push({ path: qp, reason: "element-dropped", detail: "unusable doseQuantity" });
            }
          }
        }
      }
    }
    let code: ConceptKey | null = null;
    if (r.medicationCodeableConcept) code = concept(it, r.medicationCodeableConcept, "MedicationStatement.medicationCodeableConcept");
    else if (r.medicationReference) {
      const med = rs.resolve(r.medicationReference, it.res);
      if (med?.r?.resourceType === "Medication" && med.r.code) {
        code = concept(it, med.r.code, "Medication.code");
        if (med.r.status === "entered-in-error") notes.push({ path: "Medication.status", reason: "entered-in-error" });
        else if (med.r.status != null) notes.push({ path: "Medication.status", reason: "medication-status", detail: String(med.r.status) });
        // a modifier anywhere in the Medication changes what this statement says
        walk(med.r, "Medication", (path, k) => { if (k === "modifierExtension") notes.push({ path, reason: "modifier-extension" }); }, true);
        if (med.r.implicitRules != null) notes.push({ path: "Medication.implicitRules", reason: "modifier-extension" });
        notes.push({ path: "MedicationStatement.medicationReference.reference", reason: "medication-inlined" });
        if (Object.keys(med.r).some((k) => !["resourceType", "id", "meta", "text", "code", "status", "modifierExtension", "implicitRules"].includes(k))) notes.push({ path: "Medication", reason: "element-dropped", detail: "Medication elements other than code" });
      }
    }
    if (!code) return exclude("bad-code", "medication");
    if (r.effectivePeriod && String(r.effectivePeriod.start ?? "").slice(0, 10) !== String(r.effectivePeriod.end ?? "").slice(0, 10)) return exclude("spans-days");
    const w = when(it, r, "effective", "MedicationStatement.effective");
    if (!w) return exclude("no-date");
    if (status) it.cand = { t: "med", date: w.date, time: w.time, ord: w.ord, code, status, ...(dose ? { dose } : {}) } as any;
    it.report.carried = "medications";
  }

  function procedure(it: Item) {
    const r = it.res.r, notes = it.report.notes;
    const exclude = (reason: string, detail?: string) => { it.report.outcome = "excluded"; notes.push({ path: "", reason, ...(detail ? { detail } : {}) }); };
    if (r.status === "not-done") notes.push({ path: "Procedure.status", reason: "not-done" });
    else if (r.status !== "completed" && r.status !== "entered-in-error") notes.push({ path: "Procedure.status", reason: "status-not-final", detail: String(r.status) });
    const handled = new Set([...IGNORED, "status", "subject", "code", "performedDateTime", "performedPeriod", "extension", "modifierExtension", "implicitRules"]);
    for (const k of Object.keys(r)) if (!handled.has(k)) notes.push({ path: `Procedure.${k}`, reason: "element-dropped" });
    const code = r.code ? concept(it, r.code, "Procedure.code") : null;
    if (!code) return exclude("bad-code", "Procedure.code");
    if (r.status === "completed") take(it, "Procedure.status");
    let date: string | null = null, time = "";
    if (typeof r.performedDateTime === "string") {
      const s = r.performedDateTime;
      if (isPartialDate(s)) { date = s; take(it, "Procedure.performedDateTime"); }
      else { const w = when(it, r, "performed", "Procedure.performed"); if (w) { date = w.date; time = w.time; } }
    } else if (r.performedPeriod?.start) {
      const s = String(r.performedPeriod.start), e = String(r.performedPeriod.end ?? "");
      if (isPartialDate(s.slice(0, 10)) && s.slice(0, 10) === e.slice(0, 10)) {
        date = s.slice(0, 10); notes.push({ path: "Procedure.performedPeriod", reason: "period-to-day" }); take(it, "Procedure.performedPeriod.start", "Procedure.performedPeriod.end");
        if (s.length > 10 || e.length > 10) notes.push({ path: "Procedure.performedPeriod", reason: "time-dropped", detail: "a Period within the day: the model holds a time, not a span" });
      }
      else return exclude("spans-days");
    }
    if (!date || !isHistoryDate(date)) return exclude("no-date");
    it.cand = { t: "procedure", code, date, time };
    it.report.carried = "procedures";
  }

  function condition(it: Item) {
    const r = it.res.r, notes = it.report.notes;
    const exclude = (reason: string, detail?: string) => { it.report.outcome = "excluded"; notes.push({ path: "", reason, ...(detail ? { detail } : {}) }); };
    const handled = new Set([...IGNORED, "clinicalStatus", "verificationStatus", "code", "subject", "onsetDateTime", "onsetPeriod", "asserter", "extension", "modifierExtension", "implicitRules"]);
    for (const k of Object.keys(r)) if (!handled.has(k)) notes.push({ path: `Condition.${k}`, reason: "element-dropped" });
    const code = r.code ? concept(it, r.code, "Condition.code") : null;
    if (!code) return exclude("bad-code", "Condition.code");
    let status: "active" | "resolved" | null = null;
    if (r.clinicalStatus) {
      const ci = (r.clinicalStatus.coding ?? []).findIndex((c: Json) => c?.system === SYS.conditionClinical);
      const cs = ci >= 0 ? r.clinicalStatus.coding[ci].code : undefined;
      if (cs === "active" || cs === "resolved") { status = cs; take(it, `Condition.clinicalStatus.coding[${ci}].system`, `Condition.clinicalStatus.coding[${ci}].code`); }
      else notes.push({ path: "Condition.clinicalStatus", reason: "condition-status-modifier", detail: String(cs) });
      if ((r.clinicalStatus.coding ?? []).length > 1 || r.clinicalStatus.text) notes.push({ path: "Condition.clinicalStatus", reason: "coding-dropped" });
    }
    if (r.verificationStatus) {
      const vs = (r.verificationStatus.coding ?? []).find((c: Json) => c?.system === "http://terminology.hl7.org/CodeSystem/condition-ver-status")?.code;
      if (vs === "refuted" || vs === "entered-in-error") notes.push({ path: "Condition.verificationStatus", reason: "refuted", detail: vs });
      else if (vs === "confirmed") notes.push({ path: "Condition.verificationStatus", reason: "verification-status", detail: "confirmed" });
      else notes.push({ path: "Condition.verificationStatus", reason: "unconfirmed", detail: String(vs) });
    }
    let onset: string | null = null;
    const od = r.onsetDateTime ?? r.onsetPeriod?.start;
    if (typeof od === "string") {
      if (isPartialDate(od)) { onset = od; take(it, r.onsetDateTime != null ? "Condition.onsetDateTime" : "Condition.onsetPeriod.start"); }
      else { const m = DT_RE.exec(od); if (m && isDate(m[1])) { onset = m[1]; notes.push({ path: "Condition.onset", reason: "time-dropped", detail: "a condition onset carries no time" }); } else notes.push({ path: "Condition.onset", reason: "onset-dropped", detail: od }); }
      if (r.onsetPeriod) notes.push({ path: "Condition.onsetPeriod", reason: "element-dropped", detail: "end of onset period" });
    }
    if (Object.keys(r).some((k) => k.startsWith("onset") && k !== "onsetDateTime" && k !== "onsetPeriod")) notes.push({ path: "Condition.onset[x]", reason: "onset-dropped" });
    const ak = r.asserter ? refKey(rs, r.asserter, it.res) : null;
    if (!r.asserter) notes.push({ path: "Condition.asserter", reason: "asserter-added" });
    else if (ak === person) takeRef(rs, it, "Condition.asserter.reference", r.asserter);
    else if (ak !== person) notes.push({ path: "Condition.asserter", reason: "asserter", detail: r.asserter.reference ?? JSON.stringify(r.asserter) });
    it.cand = { t: "condition", code, status, onset };
    it.report.carried = "conditions";
  }

  /* ---- blocking ---- */
  const allowed = (g: AllowGroup) => opt.allow === "all" || (opt.allow ?? []).includes(g);
  const blocked: (Note & { at: string })[] = [];
  for (const it of items) {
    const groups = it.report.notes.map((n) => REASONS[n.reason]?.group).filter((g): g is AllowGroup => !!g);
    if (!groups.length) continue;
    const notAllowed = it.report.notes.filter((n) => REASONS[n.reason]?.group && !allowed(REASONS[n.reason].group!));
    for (const n of notAllowed) blocked.push({ ...n, at: it.res.at });
    // allowed: the resource is left out, never carried without its modifier. The one exception is a name with a use:
    // that name is left out and the Patient is carried with the names that have none.
    const onlyNames = it.report.notes.every((n) => !REASONS[n.reason]?.group || n.reason === "name-use");
    if (!onlyNames) {
      it.report.outcome = "excluded"; it.cand = undefined;
      if (it === personRes) it.report.notes.push({ path: "", reason: "identity-left-out" });
    }
  }
  // a source Device left out for a modifier: the facts that named it are carried without it
  if (sourceDevice && sourceDevice.report.outcome === "excluded") for (const it of items) {
    if (it.res.r?.resourceType !== "Observation" || it.report.outcome === "excluded") continue;
    it.report.notes = it.report.notes.filter((n) => n.reason !== "device-attributed");
    if (it.res.r.device && refKey(rs, it.res.r.device, it.res) === sourceKey) it.report.notes.push({ path: "Observation.device", reason: "element-dropped", detail: "the Device was left out" });
  }
  for (const n of bundleNotes) if (REASONS[n.reason]?.group && !allowed(REASONS[n.reason].group!)) blocked.push({ ...n, at: "Bundle" });

  /* ---- date bounds and span cap ---- */
  const live = () => items.filter((it) => it.cand && it.report.outcome !== "excluded");
  const excludeCand = (it: Item, reason: string, detail?: string) => {
    it.report.outcome = "excluded";
    it.report.notes.push({ path: "", reason, ...(detail != null ? { detail } : {}) });
    it.cand = undefined;
  };
  // Check individual dated facts against CalendarDate bounds (2000-01-01..2099-12-31)
  for (const it of live()) {
    const c = it.cand!;
    if (c.t === "condition" || c.t === "procedure") continue;
    if (c.t === "interval") {
      if (c.end != null && c.start > c.end) { excludeCand(it, "malformed", `${c.start}..${c.end}`); continue; }
      if ((c.end != null && c.end < MIN_DATE) || c.start > MAX_DATE) { excludeCand(it, "outside-window", c.start); continue; }
      continue;
    }
    if (c.date < MIN_DATE || c.date > MAX_DATE) excludeCand(it, "outside-window", c.date);
  }
  let window: LiftReport["window"] = null;
  let boundStart = MIN_DATE, boundEnd = MAX_DATE;
  if (opt.window) {
    const wStart = opt.window.start;
    const wEnd = "end" in opt.window ? opt.window.end : addDays(wStart, opt.window.days - 1);
    const wDays = isDate(wStart) && isDate(wEnd) ? dayDiff(wStart, wEnd) + 1 : 0;
    if (!isDate(wStart) || !isDate(wEnd) || wDays < 1 || wDays > MAX_DAYS || wStart < MIN_DATE || wEnd > MAX_DATE) {
      return refuse(`window ${wStart}..${wEnd} is outside what the model holds (1–${MAX_DAYS} days in ${MIN_DATE}..${MAX_DATE})`, bundleNotes, items, blocked, null);
    }
    window = { start: wStart, end: wEnd, days: wDays, from: "caller" };
    boundStart = wStart; boundEnd = wEnd;
    bundleNotes.push({ path: "", reason: "window-inferred", detail: `${wStart}..${wEnd} (${wDays} days)` });
    for (const it of live()) {
      const c = it.cand!;
      if (c.t === "condition" || c.t === "procedure") continue;
      if (c.t === "interval") {
        const s = c.start, e = c.end ?? boundEnd;
        if (e < boundStart || s > boundEnd) { excludeCand(it, "outside-window", s); continue; }
        if (s < boundStart || e > boundEnd || c.end == null) it.report.notes.push({ path: "Observation.effectivePeriod", reason: "period-clipped" });
        continue;
      }
      if (c.date < boundStart || c.date > boundEnd) excludeCand(it, "outside-window", c.date);
    }
  } else {
    const dates: string[] = [];
    for (const it of live()) {
      const c = it.cand!;
      if ("date" in c && c.t !== "procedure" && c.t !== "condition") dates.push(c.date);
      if (c.t === "interval") {
        dates.push(c.start < MIN_DATE ? MIN_DATE : c.start);
        if (c.end != null) dates.push(c.end > MAX_DATE ? MAX_DATE : c.end);
      }
    }
    dates.sort();
    if (dates.length) {
      const last = dates[dates.length - 1];
      const minAllowed = addDays(last, -(MAX_DAYS - 1));
      const clampMin = minAllowed < MIN_DATE ? MIN_DATE : minAllowed;
      const first = dates[0] < clampMin ? clampMin : dates[0];
      boundStart = first; boundEnd = last;
      window = { start: first, end: last, days: dayDiff(first, last) + 1, from: "facts" };
      for (const it of live()) {
        const c = it.cand!;
        if (c.t === "condition" || c.t === "procedure") continue;
        if (c.t === "interval") {
          const s = c.start, e = c.end ?? boundEnd;
          if (e < boundStart) { excludeCand(it, "over-400-days", s); continue; }
          if (s < boundStart || e > boundEnd || c.end == null) it.report.notes.push({ path: "Observation.effectivePeriod", reason: "period-clipped" });
          continue;
        }
        if (c.date < boundStart) excludeCand(it, "over-400-days", c.date);
      }
    }
  }

  /* ---- assemble ---- */
  const m = emptyModel();
  if (exportedAt) m.exportedAt = exportedAt;
  const byKey = <T>(xs: Item[], k: (it: Item) => string) => {
    const out = new Map<string, Item[]>();
    for (const x of xs) { const kk = k(x); out.set(kk, [...(out.get(kk) ?? []), x]); }
    return out;
  };
  const cv = (it: Item) => it.cand as any;
  const tk = (it: Item) => (cv(it).time as string) || "";
  const dt = (date: string, time: string): DateTime => (time ? `${date}T${time}` : date);
  /** Leave out facts the model cannot hold together (e.g. a second kind of skin temperature). */
  const conflict = (xs: Item[], reason = "conflict", detail?: string) => { for (const it of xs) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason, ...(detail ? { detail } : {}) }); } };

  /* ---- per-day series: one entry per fact, with its date/time ---- */
  // bleeding: at each day and time the facts are a multiset of states (MAPPING.md): each flow-none fact pairs with
  // a false bleeding fact and each flow level with a true one; the unpaired false facts are no-bleeding, the unpaired
  // true ones "bleeding". A flow fact with no bleeding fact left to pair with implies its own (layer0-added).
  const bleedingEntries: ObservationEntry<Bleeding>[] = [];
  for (const [date, group] of byKey(live().filter((it) => it.cand!.t === "bleeding" || it.cand!.t === "flow"), (it) => cv(it).date)) {
    for (const [time, at] of byKey(group, tk)) {
      const fs = at.filter((g) => g.cand!.t === "bleeding" && !cv(g).v), ts = at.filter((g) => g.cand!.t === "bleeding" && cv(g).v);
      const nones = at.filter((g) => g.cand!.t === "flow" && cv(g).v === "flow-none"), levels = at.filter((g) => g.cand!.t === "flow" && cv(g).v !== "flow-none");
      const d = dt(date, time);
      const push = (state: Bleeding) => bleedingEntries.push({ date: d, value: state });
      nones.forEach((g, i) => { if (i >= fs.length) g.report.notes.push({ path: "", reason: "layer0-added" }); push("flow-none"); });
      for (let i = nones.length; i < fs.length; i++) push("no-bleeding");
      levels.forEach((g, i) => { if (i >= ts.length) g.report.notes.push({ path: "", reason: "layer0-added" }); push(cv(g).v); });
      for (let i = levels.length; i < ts.length; i++) push("bleeding");
    }
    for (const g of group) g.report.carried = `bleeding ${date}`;
  }
  if (bleedingEntries.length) m.bleeding = bleedingEntries;

  // single-valued series: several entries a day are carried, each with its own date/time
  for (const it of live().filter((x) => x.cand!.t === "one")) {
    const c = cv(it);
    const val = (CODED_SERIES as readonly string[]).includes(c.series) ? keyToCC(c.v) : c.v;
    ((m as any)[c.series] ??= []).push({ date: dt(c.date, c.time), value: val });
  }
  const symptomEntries: ObservationEntry<CodeableConcept>[] = live()
    .filter((it) => it.cand!.t === "set")
    .map((it) => ({ date: dt(cv(it).date, cv(it).time), value: keyToCC(cv(it).v) }));
  if (symptomEntries.length) m.symptoms = symptomEntries;

  // medications: one entry per statement (its status and optional dose are part of the entry)
  const medEntries: MedEntry[] = live()
    .filter((it) => it.cand!.t === "med")
    .map((it) => ({
      date: dt(cv(it).date, cv(it).time),
      code: keyToCC(cv(it).code),
      status: cv(it).status,
      ...(cv(it).dose ? { dose: cv(it).dose } : {}),
    }));
  if (medEntries.length) m.medications = medEntries;

  const toTempEntry = (g: Item): TempEntry => {
    const c = cv(g);
    const e: TempEntry = { date: dt(c.date, c.time), value: fromHundredths(c.v) };
    if (c.excluded === true) {
      e.excluded = true;
      if (c.excludeReason != null) {
        e.excludeReason = (EXCLUDE_REASON as readonly string[]).includes(c.excludeReason)
          ? c.excludeReason
          : keyToCC(c.excludeReason);
      }
    }
    return e;
  };
  // BBT: one unit (basal-body-temperature, distinct from LOINC 8310-5 general body temperature)
  {
    const all = live().filter((it) => it.cand!.t === "bbt");
    const unit = majority(all.map((it) => cv(it).unit));
    const kept: Item[] = [];
    for (const it of all) {
      const h = convertTemp(cv(it).v, cv(it).unit, unit!);
      if (h == null) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "unit", detail: `${cv(it).unit} reading among ${unit} readings` }); continue; }
      if (cv(it).unit !== unit) it.report.notes.push({ path: "Observation.valueQuantity", reason: "unit-converted", detail: `${cv(it).unit} → ${unit}` });
      cv(it).v = h; kept.push(it);
    }
    if (kept.length) m.bbt = { unit: unit as any, entries: kept.map(toTempEntry) };
  }
  // skin temperature: one kind and unit per card
  {
    const all = live().filter((it) => it.cand!.t === "skinTemp");
    const kind = majority(all.map((it) => cv(it).kind));
    const unit = majority(all.filter((it) => cv(it).kind === kind).map((it) => cv(it).unit));
    const kept: Item[] = [];
    for (const it of all) {
      if (cv(it).kind !== kind) { conflict([it], "conflict", "the card holds one kind of skin temperature"); continue; }
      const h = cv(it).unit === unit ? cv(it).v : kind === "deviation" ? null : convertTemp(cv(it).v, cv(it).unit, unit!);
      if (h == null) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "unit" }); continue; }
      if (cv(it).unit !== unit) it.report.notes.push({ path: "Observation.valueQuantity", reason: "unit-converted", detail: `${cv(it).unit} → ${unit}` });
      cv(it).v = h; kept.push(it);
    }
    if (kept.length) m.skinTemp = { kind: kind as any, unit: unit as any, entries: kept.map(toTempEntry) };
  }
  // answers: every answer, repeats and different answers at one time included
  const answerEntries: Answer[] = live()
    .filter((it) => it.cand!.t === "answer")
    .map((w) => {
      const c = cv(w);
      const val = isCodedQuestion(c.question) && typeof c.v === "string" && !answerNames(c.question).includes(c.v)
        ? keyToCC(c.v)
        : c.v;
      return { date: dt(c.date, c.time), question: c.question, value: val };
    });
  if (answerEntries.length) m.answers = answerEntries;

  // intervals: clip to the date bounds, merge same state that overlaps or touches
  {
    const all = live().filter((it) => it.cand!.t === "interval");
    const intervalEntries: Interval[] = [];
    for (const [, group] of byKey(all, (it) => JSON.stringify([cv(it).code, cv(it).value]))) {
      // Periods (and daily facts) of one state that overlap or touch mean their union, as normalize() writes it
      const spans = group.map((it) => {
        const rawS = cv(it).start as string;
        const rawE = (cv(it).end as string | null) ?? boundEnd;
        return { s: rawS < boundStart ? boundStart : rawS, e: rawE > boundEnd ? boundEnd : rawE, day: cv(it).day as boolean };
      }).sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.e < b.e ? -1 : a.e > b.e ? 1 : 0));
      const merged: { s: string; e: string; day: boolean }[] = [];
      for (const x of spans) {
        const last = merged[merged.length - 1];
        if (last && x.s <= addDays(last.e, 1)) { if (x.e > last.e) last.e = x.e; last.day = last.day || x.day; }
        else merged.push({ ...x });
      }
      for (const x of merged) intervalEntries.push({ code: keyToCC(cv(group[0]).code), value: keyToCC(cv(group[0]).value), start: x.s, end: x.e });
      // Periods (or daily facts) of one state that overlap or touch: the card writes their union, a spelling change (the profiles' cy-b-interval-merge)
      if (merged.length < spans.length || spans.some((x) => x.day)) for (const it of group) if (it.report.outcome !== "excluded") it.report.notes.push({ path: "", reason: "state-merged" });
    }
    if (intervalEntries.length > LIMITS.maxIntervals) {
      intervalEntries.length = LIMITS.maxIntervals;
      bundleNotes.push({ path: "", reason: "limit", detail: `intervals over ${LIMITS.maxIntervals}` });
    }
    if (intervalEntries.length) m.intervals = intervalEntries;
  }

  // procedures: unified FhirDateTime (1900..2150); time allowed whenever date is full YYYY-MM-DD
  const procEntries: Procedure[] = live()
    .filter((it) => it.cand!.t === "procedure")
    .map((g) => {
      const date: string = cv(g).date;
      const time: string = date.length === 10 ? cv(g).time : "";
      return { date: dt(date, time), code: keyToCC(cv(g).code) };
    });
  if (procEntries.length > LIMITS.maxProcedures) {
    procEntries.length = LIMITS.maxProcedures;
    bundleNotes.push({ path: "", reason: "limit", detail: `procedures over ${LIMITS.maxProcedures}` });
  }
  if (procEntries.length) m.procedures = procEntries;

  // conditions: every statement (the same condition stated twice, alike or not, is two)
  const condEntries: ConditionEntry[] = live()
    .filter((it) => it.cand!.t === "condition")
    .map((w) => {
      let onset: string | null = cv(w).onset;
      if (onset && !isHistoryDate(onset)) { w.report.notes.push({ path: "Condition.onset", reason: "onset-dropped", detail: onset }); onset = null; }
      return { code: keyToCC(cv(w).code), ...(cv(w).status ? { status: cv(w).status } : {}), ...(onset ? { onset } : {}) };
    });
  if (condEntries.length) m.conditions = condEntries;

  /**
   * One valueType (and for a quantity one unit) per component code on the whole card, the most common
   * over every reading of every components series: a component in another unit is converted when
   * the conversion is exact (a spelling change) and left out of its reading otherwise.
   */
  const compDefs = new Map<ConceptKey, { valueType: "boolean" | "coded" | "quantity"; unit?: string }>();
  {
    const byComp = new Map<ConceptKey, { valueType: string; unit?: string }[]>();
    for (const it of live()) if (it.cand!.t === "custom" && cv(it).valueType === "components") for (const c of cv(it).v) { const l = byComp.get(c.code) ?? []; l.push({ valueType: c.valueType, unit: c.unit }); byComp.set(c.code, l); }
    for (const [kc, l] of byComp) {
      const vt = majority(l.map((x) => x.valueType)) as "boolean" | "coded" | "quantity";
      compDefs.set(kc, vt === "quantity" ? { valueType: vt, unit: majority(l.filter((x) => x.valueType === "quantity").map((x) => x.unit!))! } : { valueType: vt });
    }
  }
  /**
   * A components series from its readings (each reading one entry, repeats included), at most 16
   * components. A reading with no component left is no entry (the model's one rule for readings).
   */
  function componentsSeries(code: ConceptKey, kept: Item[]): CustomSeries | null {
    const count = new Map<ConceptKey, number>();
    for (const it of kept) for (const c of cv(it).v) count.set(c.code, (count.get(c.code) ?? 0) + 1);
    let codes = [...count.keys()];
    if (codes.length > LIMITS.maxComponents) codes = codes.sort((a, b) => count.get(b)! - count.get(a)!).slice(0, LIMITS.maxComponents);
    const defs: CustomComponent[] = codes.map((kc) => {
      const d = compDefs.get(kc)!;
      return d.valueType === "quantity" ? { code: keyToCC(kc), valueType: "quantity", unit: d.unit! } : { code: keyToCC(kc), valueType: d.valueType };
    });
    const defByKey = new Map(codes.map((kc, j) => [kc, defs[j]]));
    const drop = (it: Item, detail: string) => it.report.notes.push({ path: "Observation.component", reason: "component-dropped", detail });
    const entries: CustomComponentsEntry[] = [];
    for (const it of kept) {
      const comps: CustomComponentValue[] = [];
      for (const c of cv(it).v) {
        const d = defByKey.get(c.code);
        if (!d) { it.report.notes.push({ path: "Observation.component", reason: "limit", detail: `component ${c.code}: over ${LIMITS.maxComponents} components in the series` }); continue; }
        if (d.valueType !== c.valueType) { drop(it, `${c.code}: ${c.valueType}, while the card holds it as ${d.valueType}`); continue; }
        let v = c.v;
        if (d.valueType === "quantity") {
          if (c.unit !== d.unit) {
            v = convertExact(c.v, c.unit, d.unit);
            if (v == null) { drop(it, `${c.code}: ${c.unit}, while the card holds it in ${d.unit}`); continue; }
            it.report.notes.push({ path: "Observation.component", reason: "unit-converted", detail: `${c.code}: ${c.unit} → ${d.unit}` });
          }
          if (!(Math.abs(v) < LIMITS.quantityLimit)) { drop(it, `${c.code}: ${v}: the model holds magnitudes below ${LIMITS.quantityLimit}`); continue; }
          const dp = decimalParts(v, LIMITS.quantityMaxScale);
          if (!dp) { drop(it, `${c.code}: ${v} has more than ${LIMITS.quantityMaxScale} decimals`); continue; }
          v = fromDecimalParts(dp.int, dp.scale);
        } else if (d.valueType === "coded") {
          v = keyToCC(v);
        }
        comps.push({ code: keyToCC(c.code), value: v });
      }
      if (comps.length) entries.push({ date: dt(cv(it).date, cv(it).time), components: comps });
      else { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "component-dropped", detail: "no component left" }); }
    }
    return entries.length ? { code: keyToCC(code), valueType: "components", components: defs, entries } : null;
  }

  // custom series: one valueType (the most common) and one unit per code
  {
    const all = live().filter((it) => it.cand!.t === "custom");
    const series: CustomSeries[] = [];
    for (const [code, group] of byKey(all, (it) => cv(it).code)) {
      const valueType = majority(group.map((it) => cv(it).valueType)) as "boolean" | "coded" | "quantity" | "components";
      const unit = valueType === "quantity" ? majority(group.filter((it) => cv(it).valueType === "quantity").map((it) => cv(it).unit)) : undefined;
      const kept: Item[] = [];
      for (const it of group) {
        if (cv(it).valueType !== valueType) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "value-type", detail: `${cv(it).valueType} among ${valueType} facts of ${code}` }); continue; }
        if (valueType === "quantity" && cv(it).unit !== unit) {
          const v = convertExact(cv(it).v, cv(it).unit, unit!);
          if (v == null) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "unit", detail: `${cv(it).unit} among ${unit} facts of ${code}` }); continue; }
          it.report.notes.push({ path: "Observation.valueQuantity", reason: "unit-converted", detail: `${cv(it).unit} → ${unit}` });
          cv(it).v = v;
        }
        if (valueType === "quantity" && !(Math.abs(cv(it).v) < LIMITS.quantityLimit)) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "out-of-range", detail: `${cv(it).v}: the model holds magnitudes below ${LIMITS.quantityLimit}` }); continue; }
        if (valueType === "quantity") {
          const dp = decimalParts(cv(it).v, LIMITS.quantityMaxScale);
          if (!dp) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "precision", detail: String(cv(it).v) }); continue; }
          cv(it).v = fromDecimalParts(dp.int, dp.scale);
        }
        kept.push(it);
      }
      if (!kept.length) continue;
      if (valueType === "components") { const s = componentsSeries(code, kept); if (s) series.push(s); continue; }
      const entries = kept.map((it) => ({
        date: dt(cv(it).date, cv(it).time),
        value: valueType === "coded" ? keyToCC(cv(it).v) : cv(it).v,
      }));
      series.push(valueType === "quantity"
        ? { code: keyToCC(code), valueType, unit: unit!, entries }
        : { code: keyToCC(code), valueType, entries } as any);
    }
    // at most 32 series: keep those with the most facts
    series.sort((a, b) => b.entries.length - a.entries.length);
    for (const s of series.slice(LIMITS.maxCustomSeries)) {
      const sk = ccToKey(s.code);
      for (const it of all) if (cv(it)?.code === sk) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "limit", detail: "over 32 custom series" }); }
    }
    if (series.length) m.custom = series.slice(0, LIMITS.maxCustomSeries);
  }

  /* ---- person and source ---- */
  if (personRes && personRes.report.outcome !== "excluded") {
    const r = personRes.res.r, notes = personRes.report.notes;
    const names: Json[] = Array.isArray(r.name) ? r.name : [];
    // a name with a use is never carried (its use is a modifier the model cannot hold; reported as name-use)
    const usable = names.filter((n) => n?.use == null && (typeof n.family === "string" || Array.isArray(n.given)));
    const n = usable[0];
    const p: any = {};
    if (n) {
      const okName = (s: unknown) => typeof s === "string" && !labelProblem(s) && [...s].length <= LIMITS.patientNameMaxChars;
      const ni = names.indexOf(n);
      if (okName(n.family)) { p.family = n.family; take(personRes, `Patient.name[${ni}].family`); }
      const given = (Array.isArray(n.given) ? n.given : []).filter(okName);
      if (given.length) p.given = given.slice(0, LIMITS.patientGivenMax);
      (Array.isArray(n.given) ? n.given : []).forEach((g: Json, gi: number) => { if (p.given?.includes(g) && gi < LIMITS.patientGivenMax) take(personRes, `Patient.name[${ni}].given[${gi}]`); });
      const lost = (n.family != null && !p.family) || (n.given ?? []).length !== (p.given ?? []).length || Object.keys(n).some((k) => !["family", "given"].includes(k)) || usable.length > 1;
      if (lost) notes.push({ path: "Patient.name", reason: "name-reduced" });
    } else if (names.some((x) => x?.use == null)) notes.push({ path: "Patient.name", reason: "name-reduced", detail: "no usable name" });
    if (r.birthDate != null) {
      if (isHistoryDate(r.birthDate)) { p.birthDate = r.birthDate; take(personRes, "Patient.birthDate"); }
      else notes.push({ path: "Patient.birthDate", reason: "birthdate-dropped", detail: String(r.birthDate) });
    }
    if (Object.keys(p).length) m.patient = p;
    personRes.report.carried = "patient";
  } else if (person && !personRes) bundleNotes.push({ path: "", reason: "element-dropped", detail: `subject ${person.slice(4)} is not in the Bundle; the card's Patient carries no identity` });
  else if (!person && !items.some((it) => it.res.r?.resourceType === "Patient")) bundleNotes.push({ path: "", reason: "patient-added" });
  if (sourceDevice && sourceDevice.report.outcome !== "excluded") {
    const r = sourceDevice.res.r;
    const name = deviceName(r);
    const v = Array.isArray(r.version) ? r.version[0]?.value : undefined;
    m.source = { name: name.name, ...(typeof v === "string" && !labelProblem(v) && [...v].length <= 32 ? { version: v } : {}) };
    sourceDevice.report.carried = "source";
  }

  /* ---- displays and text labels on non-built-in coded CodeableConcepts ---- */
  {
    const voteMap = (pairs: (it: Item) => [ConceptKey, string][]) => {
      const votes = new Map<ConceptKey, Map<string, number>>();
      for (const it of items) if (it.report.outcome !== "excluded") for (const [k, d] of pairs(it)) {
        const v = votes.get(k) ?? new Map(); v.set(d, (v.get(d) ?? 0) + 1); votes.set(k, v);
      }
      const winners: Record<string, string> = {};
      for (const [k, v] of votes) {
        const sorted = [...v.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
        winners[k] = sorted[0][0];
        if (sorted.length > 1) for (const it of items) if (pairs(it).some(([kk, d]) => kk === k && d !== sorted[0][0])) it.report.notes.push({ path: "", reason: "label-conflict", detail: k });
      }
      return winners;
    };
    const displays = voteMap((it) => it.labels);
    const texts = voteMap((it) => it.texts);
    attachEscapeTexts(m, displays, texts);
    for (const it of items) if (it.report.outcome !== "excluded") {
      for (const u of it.unlabeled) if (displays[u.k] != null) it.report.notes.push({ path: `${u.path}.display`, reason: "label-added", detail: u.k });
      for (const u of it.untexted) if (texts[u.k] != null) it.report.notes.push({ path: `${u.path}.text`, reason: "label-added", detail: u.k });
    }
  }

  /* ---- every key accounted for: carried (taken), named by a note, or reported here as dropped ---- */
  for (const it of items) if (it.report.outcome !== "excluded" && it.res.r && typeof it.res.r === "object") {
    for (const path of unaccounted(it.res.r, it.res.r.resourceType, it.taken, it.report.notes)) it.report.notes.push({ path, reason: "element-dropped", detail: "not carried" });
  }

  /* ---- outcome per resource ---- */
  for (const it of items) {
    if (it.report.outcome === "excluded") continue;
    if (!it.report.carried) { it.report.outcome = "excluded"; it.report.notes.push({ path: "", reason: "no-place", detail: "contributed nothing" }); continue; }
    it.report.outcome = it.report.notes.length ? "changed" : "exact";
  }

  const report = summarize(items, bundleNotes, blocked, window);
  if (blocked.length) {
    const what = [...new Set(blocked.map((b) => `${b.path || b.reason}${b.detail ? ` = ${b.detail}` : ""}`))];
    return { ok: false, model: null, report, refusal: `${blocked.length} item(s) carry a modifier or status the model cannot hold (${what.slice(0, 6).join("; ")}${what.length > 6 ? `; … ${what.length - 6} more` : ""}). Leaving them out would change what they mean, so nothing is carried until their groups are allowed: ${[...new Set(blocked.map((b) => REASONS[b.reason].group))].join(", ")}` };
  }
  // "reduced is reduced": the card is flagged when the input said it was subsetted, or when the lift lost anything
  if (reducedTag || report.loses) m.reduced = true;
  // the one limit on the whole card: which facts to leave out would be a choice the lifter does not make
  const nFacts = countFacts(m);
  if (nFacts > MAX_FACTS) return { ok: false, model: null, report, refusal: `limit: the Bundle has ${nFacts} facts; the model holds ${MAX_FACTS}` };
  const errs = errors(m);
  if (errs.length) return { ok: false, model: null, report, refusal: `internal: the lifted model is invalid: ${errs.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join("; ")}` };
  const model = normalize(m);
  if (opt.strict && (report.counts.changed || report.counts.excluded || bundleNotes.length)) {
    return { ok: false, model: null, report, refusal: `strict: ${report.counts.changed} resource(s) changed, ${report.counts.excluded} left out, ${bundleNotes.length} Bundle-level change(s)` };
  }
  return { ok: true, model, report };
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** Attach winning display and text strings to every non-built-in coded CodeableConcept in `m`. */
function attachEscapeTexts(m: CycleLog, displays: Record<string, string>, texts: Record<string, string>) {
  if (!Object.keys(displays).length && !Object.keys(texts).length) return;
  const set = (cc: unknown) => {
    if (!isCodeableConcept(cc) || !("coding" in cc) || !Array.isArray(cc.coding) || cc.coding.length !== 1) return;
    const c = cc.coding[0];
    const k = codingToKey(c);
    if (isBuiltinDisplayKey(k)) return;
    if (displays[k] != null) c.display = displays[k];
    if (texts[k] != null) (cc as any).text = texts[k];
  };
  for (const e of m.symptoms ?? []) set(e.value);
  for (const e of m.medications ?? []) set(e.code);
  for (const t of [m.bbt, m.skinTemp]) for (const e of t?.entries ?? []) set(e.excludeReason);
  for (const s of CODED_SERIES) for (const e of ((m as any)[s] ?? [])) set(e.value);
  for (const iv of m.intervals ?? []) if ("code" in iv) { set(iv.code); set(iv.value); }
  for (const p of m.procedures ?? []) set(p.code);
  for (const c of m.conditions ?? []) set(c.code);
  for (const a of m.answers ?? []) set(a.value);
  for (const c of m.custom ?? []) {
    set(c.code);
    if (c.valueType === "coded") for (const e of c.entries) set(e.value);
    else if (c.valueType === "components") {
      for (const k of c.components) set(k.code);
      for (const e of c.entries) for (const cv of e.components) { set(cv.code); set(cv.value); }
    }
  }
}

/** Mark JSON paths as carried. */
function take(it: Item, ...paths: string[]) { for (const p of paths) it.taken.add(p); }
/** Mark a Reference.reference as carried; a form R4 does not resolve, read by type and id, is a spelling change. */
function takeRef(rs: Resolver, it: Item, path: string, ref: Json) {
  take(it, path);
  const l = rs.lookup(ref, it.res);
  if (l && !l.conformant) it.report.notes.push({ path, reason: "reference-spelling", detail: ref.reference });
}
/** The base of this project's profile URLs. */
export const PROFILE_PREFIX = PROFILE_URL("");
/**
 * meta.profile[i] is a conformance claim, nothing to report, only when it is the first naming the
 * profile of this resource (or of the Bundle); a sibling profile, another URL or a repeat is not carried.
 */
const ownProfile = (list: unknown[], i: number, name: string | null) => name != null && list[i] === PROFILE_URL(name) && list.indexOf(list[i]) === i;
/** The displays the decoder writes on built-in Observation codes. */
const FIXED_DISPLAY = new Map(Object.values(OBS).filter((c: any) => c.display).map((c: any) => [conceptKey(c.system, c.code), c.display as string]));
const strip = (p: string) => p.replace(/\[\d+\]/g, "");
/**
 * The top-most JSON paths of a resource that are neither taken (exact paths, with indices) nor under a note's path
 * (indices ignored, so a note on "X.coding" covers every coding). Contained resources are items of their own.
 */
export function unaccounted(r: Json, root: string, taken: Set<string>, notes: Note[]): string[] {
  const notePaths = notes.map((n) => (n.path === "" ? root : strip(n.path)));
  if (notes.some((n) => n.path === "")) return [];
  const covered = (p: string) => {
    for (const t of taken) if (p === t || p.startsWith(t + ".") || p.startsWith(t + "[")) return true;
    const sp = strip(p);
    return notePaths.some((n) => sp === n || sp.startsWith(n + ".") || sp.startsWith(n + "["));
  };
  // a subtree is reported once at its top when nothing inside it is carried
  const anyTaken = (p: string) => { for (const t of taken) if (t === p || t.startsWith(p + ".") || t.startsWith(p + "[")) return true; return false; };
  const out: string[] = [];
  const visit = (v: Json, p: string) => {
    if (v === undefined || covered(p)) return; // undefined: not in the JSON
    if (v !== null && typeof v === "object" && anyTaken(p)) {
      if (Array.isArray(v)) v.forEach((x, i) => visit(x, `${p}[${i}]`));
      else for (const k of Object.keys(v)) visit(v[k], `${p}.${k}`);
      return;
    }
    out.push(p);
  };
  for (const k of Object.keys(r)) { if (k === "contained" && taken.has(`${root}.contained`)) continue; visit(r[k], `${root}.${k}`); }
  return out;
}

/** The Period Tracking guide's code system and its eight concepts, read only with the guideCodes option. */
const GUIDE_SYSTEM = "https://cycle.fhir.me/CodeSystem/cycle";
const GUIDE_CODES = new Set(["menstrual-bleeding", "menstrual-flow", "symptom", "flow-none", "flow-spotting", "flow-light", "flow-moderate", "flow-heavy"]);
const MODEL_OFFSET = /^[+-](0\d|1[0-4]):(00|15|30|45)$/;
/**
 * The model's TimeOfDay from a DT_RE match ("HH:MM±HH:MM", ":SS" when not 00) and the instant in ms,
 * or null when the time cannot be carried (reported through `lose`).
 */
function timeOfDay(m: RegExpExecArray, lose: (reason: string, detail: string) => void): { time: string; ord: number } | null {
  if (m[2] == null) return null;
  const hhmm = `${m[2]}:${m[3]}`, sec = m[4] ?? "00", frac = m[5];
  if (+m[2] > 23 || +m[3] > 59 || +sec > 59) { lose("time-dropped", `${hhmm}:${sec}: not a valid time of day`); return null; }
  if (m[4] == null) { lose("time-dropped", `${hhmm}: no seconds, so not an R4 dateTime`); return null; }
  if (m[6] == null) { lose("time-dropped", `${hhmm}: no UTC offset`); return null; }
  const off = m[6] === "Z" ? "+00:00" : m[6];
  if (m[6] === "Z" || (frac && /^\.0+$/.test(frac))) lose("time-spelling", m[6] === "Z" ? "Z for +00:00" : "zero fractional seconds");
  if (!MODEL_OFFSET.test(off) || off === "-00:00") { lose("time-dropped", `offset ${off}: the model holds offsets of whole quarter hours up to ±14:00, not -00:00`); return null; }
  if (frac && !/^\.0+$/.test(frac)) lose("time-fraction", `${hhmm}:${sec}${frac}`);
  const time = `${hhmm}${sec === "00" ? "" : `:${sec}`}${off}`;
  const ord = Date.parse(`${m[1]}T${hhmm}:${sec}${off}`);
  return { time, ord };
}

/** R4 v3-ObservationValue SUBSETTED: "some information has been removed". */
const SUBSETTED_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
const isSubsetted = (t: Json) => t?.system === SUBSETTED_SYSTEM && t?.code === "SUBSETTED";
const takeSubsetted = (meta: Json) => Array.isArray(meta?.tag) && meta.tag.some(isSubsetted);
function withoutSubsetted(meta: Json): Json {
  if (!Array.isArray(meta?.tag)) return meta;
  const tag = meta.tag.filter((t: Json) => !isSubsetted(t));
  const { tag: _, ...rest } = meta;
  return tag.length ? { ...rest, tag } : rest;
}
/** The code and date of a resource, for a report that can be shown without the input. */
function describeInto(rep: ResourceReport, r: Json) {
  const cc = r.code ?? r.medicationCodeableConcept;
  const c = Array.isArray(cc?.coding) ? cc.coding.find((x: Json) => typeof x?.code === "string") : null;
  if (c || typeof cc?.text === "string") rep.code = { ...(c?.system ? { system: c.system } : {}), ...(c ? { code: c.code } : {}), ...(typeof c?.display === "string" ? { display: c.display } : {}), ...(typeof cc?.text === "string" ? { text: cc.text } : {}) };
  const raw = r.effectiveDateTime ?? r.effectiveInstant ?? r.effectivePeriod?.start ?? r.performedDateTime ?? r.performedPeriod?.start ?? r.onsetDateTime ?? r.onsetPeriod?.start ?? r.birthDate;
  if (typeof raw === "string") rep.date = raw.slice(0, 10);
}


/** Visits every object key in a resource (not into contained resources). */
function walk(v: Json, path: string, f: (path: string, key: string) => void, top = false) {
  if (Array.isArray(v)) { v.forEach((x) => walk(x, path, f)); return; }
  if (!v || typeof v !== "object") return;
  for (const k of Object.keys(v)) {
    if (top && k === "contained") continue;
    if (k === "extension" || k === "modifierExtension") { f(`${path}.${k}`, k); continue; }
    walk(v[k], `${path}.${k}`, f);
  }
}

function majority<T>(xs: T[]): T | undefined {
  const c = new Map<T, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

function summarize(items: Item[], bundle: Note[], blocked: (Note & { at: string })[], window: LiftReport["window"]): LiftReport {
  const counts = { exact: 0, changed: 0, excluded: 0 };
  const byReason: Record<string, number> = {};
  for (const it of items) {
    counts[it.report.outcome]++;
    for (const r of new Set(it.report.notes.map((n) => n.reason))) byReason[r] = (byReason[r] ?? 0) + 1;
  }
  for (const n of bundle) byReason[n.reason] = (byReason[n.reason] ?? 0) + 1;
  const losing = { resources: 0, bundle: 0, byReason: {} as Record<string, number> };
  for (const it of items) {
    for (const n of it.report.notes) n.loss = loses(n.reason);
    it.report.loss = it.report.notes.some((n) => n.loss);
    if (it.report.loss) losing.resources++;
    for (const r of new Set(it.report.notes.filter((n) => n.loss).map((n) => n.reason))) losing.byReason[r] = (losing.byReason[r] ?? 0) + 1;
  }
  for (const n of bundle) { n.loss = loses(n.reason); if (n.loss) { losing.bundle++; losing.byReason[n.reason] = (losing.byReason[n.reason] ?? 0) + 1; } }
  return { resources: items.map((it) => it.report), bundle, blocked, window, counts, byReason, loses: losing.resources + losing.bundle > 0, losing };
}

function refuse(why: string, bundle: Note[], items: Item[] = [], blocked: (Note & { at: string })[] = [], window: LiftReport["window"] = null): LiftResult {
  return { ok: false, model: null, report: summarize(items, bundle, blocked, window), refusal: why };
}

/** A readable report: counts, the window, and each reason with how many resources it touched and a few examples. */
export function formatReport(res: LiftResult, examples = 3): string {
  const r = res.report, out: string[] = [];
  out.push(`lift: ${res.ok ? "ok" : `REFUSED: ${res.refusal}`}`);
  if (r.window) out.push(`window: ${r.window.start}, ${r.window.days} days (from ${r.window.from})`);
  out.push(`resources: ${r.counts.exact} exact, ${r.counts.changed} changed, ${r.counts.excluded} left out`);
  if (res.ok) out.push(r.loses
    ? `reduced: yes, because the lift lost information: ${r.losing.resources} resource(s)${r.losing.bundle ? ` and ${r.losing.bundle} Bundle-level item(s)` : ""} (${Object.entries(r.losing.byReason).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ")})`
    : res.model?.reduced ? "reduced: yes, the input carries the SUBSETTED tag; the lift lost nothing" : "reduced: no, nothing was lost");
  if (r.bundle.length) out.push(`Bundle-level: ${r.bundle.map((n) => `${n.path || "(bundle)"} ${n.reason}${n.detail ? ` (${n.detail})` : ""}`).join("; ")}`);
  if (r.blocked.length) {
    out.push("blocking (would change meaning if left out):");
    for (const b of r.blocked.slice(0, 10)) out.push(`  entry ${b.at} ${b.path}: ${b.reason}${b.detail ? ` (${b.detail})` : ""} [allow: ${REASONS[b.reason].group}]`);
    if (r.blocked.length > 10) out.push(`  … ${r.blocked.length - 10} more`);
  }
  const reasons = Object.entries(r.byReason).sort((a, b) => b[1] - a[1]);
  if (reasons.length) out.push("reasons (resources touched):");
  for (const [reason, n] of reasons) {
    const ex = r.resources.filter((x) => x.notes.some((nn) => nn.reason === reason)).slice(0, examples)
      .map((x) => { const nn = x.notes.find((y) => y.reason === reason)!; return `${x.resourceType}#${x.at}${nn.path ? ` ${nn.path}` : ""}${nn.detail ? ` (${nn.detail})` : ""}`; });
    out.push(`  ${String(n).padStart(5)}  ${reason}${loses(reason) ? " [loses]" : ""}: ${REASONS[reason]?.text ?? ""}${ex.length ? `\n         e.g. ${ex.join("; ")}` : ""}`);
  }
  return out.join("\n");
}
