/**
 * cycle-log model: the input of the cycle-log codec.
 *
 * This file is the NORMATIVE definition of the model JSON that an app exports and
 * the codec encodes into one QR code: consumer menstrual-cycle tracking spanning
 * up to 10,000 days. It contains only types and their documentation.
 * `model.schema.json` (JSON Schema 2020-12) is derived from it; where the two
 * differ, this file and `validate()` in `model.ts` win.
 * Published at https://joshuamandel.com/shc2-poc/codecs/cycle-log/model.d.ts
 *
 * Conventions
 * - Per-day series are sparse objects keyed by calendar date `YYYY-MM-DD`
 *   (2000-01-01 to 2099-12-31). Across all daily series, intervals and answers,
 *   the earliest to latest recorded date spans at most 10,000 days.
 * - NOT RECORDED is an omitted date key, an empty set `[]`, or an absent / `null`
 *   top-level field. Absence never means "no". `null` is not allowed as a value
 *   inside a date map.
 * - An EXPLICIT NEGATIVE is always its own value ("no-bleeding", pain 0,
 *   sex "none", a medication "not-taken", a boolean `false`, ...).
 * - A concept (`ConceptKey`) is a coding from any code system. Every coded slot
 *   accepts any concept as an escape, so the built-in values below are
 *   shortcuts (cheap to encode), never the limit of what can be said.
 * - Integer fields (`pain`, `volume`, `sleep`, numeric `answers`) are integers,
 *   written in JSON as -?(0|[1-9][0-9]*). Decimal fields (`bbt` and `skinTemp`
 *   to 2 decimal places; medication doses and custom quantities to 6 decimal
 *   places) are natural decimals -?(0|[1-9][0-9]*)(\.[0-9]+)? (no scientific
 *   notation, no "-0").
 * - Order inside arrays of statements, sets and date maps is free; the codec sorts.
 * - A date of a per-day series is normally one value (or, for a set series, a set
 *   of items). A date with several entries, or entries with times of day, is
 *   written as an array of `Entry` objects ({value, time?}) instead; see `Day`.
 * - Objects carry only the fields listed here; any other field is an error.
 *
 * Tags: `@minimum` / `@maximum` bound a number (for a per-day map: each
 * entry); `@maxLength` bounds a string in Unicode code points; `@maxItems`
 * bounds an array; `@code` is the concept a built-in value stands for.
 */

/* ======================================================================== */
/* The model                                                                 */
/* ======================================================================== */

/** One card: consumer cycle tracking keyed by calendar date. An empty object `{}` is valid. */
export interface CycleLog {
  /**
   * Who the card is about, kept deliberately small. Not recorded: null or absent;
   * the card then carries no identity at all.
   */
  patient?: PatientInfo | null;
  /** The source app: its name and version. Not recorded: null or absent. */
  source?: Source | null;
  /**
   * When the card was exported, as an ISO instant with UTC offset (mapped to
   * FHIR `Bundle.timestamp`). Not recorded: null or absent.
   */
  exportedAt?: IsoInstant | null;
  /**
   * The sender deliberately left out data to fit a size: a series, time of day, or
   * label that is absent may have been tracked; recorded values are never altered.
   * It says nothing about what was left out. Not reduced: false, null or absent
   * (canonical: false). Written as the Bundle tag SUBSETTED.
   */
  reduced?: boolean | null;
  /**
   * Conditions the person reports having (background context such as PCOS or
   * fibroids). Not recorded: [] or absent. Explicit negative: status "resolved".
   * A condition stated more than once (even differently) is carried as stated.
   */
  conditions?: ConditionEntry[] | null;
  /**
   * Menstrual bleeding by date. Omitted date: not recorded. Explicit negative:
   * "no-bleeding" (or "flow-none").
   */
  bleeding?: DateMap<Bleeding> | null;
  /**
   * Collected menstrual fluid by date, whole mL (a smart or graduated cup). Fluid,
   * not blood: the blood fraction varies widely between people, so a fluid volume
   * does not establish a blood loss. Independent of `bleeding`: neither implies
   * the other. Omitted date: not recorded. Explicit negative: 0.
   * @minimum 0
   * @maximum 500
   */
  volume?: DateMap<number> | null;
  /**
   * Pain on a 0-10 numeric rating scale by date (LOINC 72514-3). Omitted date:
   * not recorded. Explicit negative: 0 ("no pain"). Another scale goes in a custom
   * series.
   * @minimum 0
   * @maximum 10
   */
  pain?: DateMap<number> | null;
  /**
   * The symptoms present on each date, as a set of concepts (presence only; for
   * severity use a custom coded series). Built-ins: `BuiltinSymptom`; any other
   * concept is an escape. Omitted date (or []): not recorded. There is no explicit
   * "symptom absent".
   */
  symptoms?: DateSetMap<ConceptKey> | null;
  /** Basal body temperature (waking readings). Not recorded: null or absent. */
  bbt?: Bbt | null;
  /**
   * Nightly skin or wrist temperature from a wearable (one device per card).
   * Never pooled with BBT. Not recorded: null or absent.
   */
  skinTemp?: SkinTemp | null;
  /** Cervical mucus by date. Omitted date: not recorded. "dry" is a value. */
  mucus?: DateMap<Mucus | ConceptKey> | null;
  /** LH (ovulation) test result by date. Omitted date: not recorded. Explicit negative: "negative". */
  ovulationTest?: DateMap<OvulationTest | ConceptKey> | null;
  /** Progesterone (PdG) urine test result by date. Omitted date: not recorded. Explicit negative: "negative". */
  progesteroneTest?: DateMap<TestResult | ConceptKey> | null;
  /** Pregnancy test result by date. Omitted date: not recorded. Explicit negative: "negative". */
  pregnancyTest?: DateMap<TestResult | ConceptKey> | null;
  /** Sexual intercourse by date. Omitted date: not recorded. Explicit negative: "none". */
  sex?: DateMap<Sex | ConceptKey> | null;
  /** Mood by date on a 7-point valence scale. Omitted date: not recorded. Other mood scales or multi-select moods go in a custom series. */
  mood?: DateMap<Mood | ConceptKey> | null;
  /** Energy by date on a 4-point scale. Omitted date: not recorded. */
  energy?: DateMap<Energy | ConceptKey> | null;
  /**
   * Minutes of sleep ending on each date (attributed to the wake day). Omitted
   * date: not recorded. 0 is a value (no sleep).
   * @minimum 0
   * @maximum 1440
   */
  sleep?: DateMap<number> | null;
  /**
   * Contraceptive pill log by date. Which pill is named by the contraception
   * interval covering the date. Omitted date: not recorded. Explicit negative:
   * "missed".
   */
  pill?: DateMap<PillLog> | null;
  /**
   * Medications by date (a dose taken twice is two entries with their times).
   * Built-ins: `BuiltinMedication`; any other product (RxNorm, SNOMED CT, ...) is
   * an escape. Omitted date (or []): not recorded. Explicit negative: status
   * "not-taken" (a missed dose).
   */
  medications?: DateSetMap<MedEntry> | null;
  /**
   * States that last over a range of calendar dates: contraception, pregnancy,
   * breastfeeding, or any other coded state. Not recorded: [] or absent. Explicit
   * negative for contraception: kind "none". Intervals of one state that overlap
   * or touch are one interval: normalize merges them.
   * @maxItems 256
   */
  intervals?: Interval[] | null;
  /**
   * Procedures: full date YYYY-MM-DD (with optional time) or partial date YYYY or
   * YYYY-MM for history. Not recorded: [] or absent. A procedure listed twice is
   * two procedures.
   * @maxItems 512
   */
  procedures?: Procedure[] | null;
  /**
   * Screening questions the person answered, each on the calendar date they
   * answered it. What they said, never a value computed from the log. Not
   * recorded: [] or absent. A question answered more than once (even differently,
   * at one time) is carried as answered.
   */
  answers?: Answer[] | null;
  /**
   * Per-day series without a built-in slot, each with its own Observation code and
   * one of three value shapes, or a reading of several components (blood pressure).
   * Not recorded: [] or absent. One series per code.
   * @maxItems 32
   */
  custom?: CustomSeries[] | null;
  /**
   * Display text for concepts in code systems outside the well-known terminologies
   * (app-specific codes). Keys are concept keys used somewhere on the card;
   * built-ins, SNOMED CT, LOINC, RxNorm and the other well-known systems never take
   * a label (receivers look their displays up). Not recorded: {} or absent.
   */
  labels?: Record<ConceptKey, string> | null;
}

/* ======================================================================== */
/* Shared shapes                                                             */
/* ======================================================================== */

/**
 * A coding from any code system. A SNOMED CT concept is its bare id ("25064002",
 * 6-18 digits with a valid Verhoeff check digit). Any other system is
 * "<system>|<code>": the system an absolute URI of printable ASCII without spaces
 * or "|" (at most 255 characters), the code 1-128 characters with no control
 * characters and no leading, trailing or repeated spaces. "http://snomed.info/sct|<id>"
 * is accepted and means the bare id.
 * @example "25064002"
 * @example "http://www.nlm.nih.gov/research/umls/rxnorm|310965"
 * @example "https://app.invalid/CodeSystem/symptoms|brain-fog"
 */
export type ConceptKey = string;

/**
 * A calendar date YYYY-MM-DD from 2000-01-01 to 2099-12-31 (real Gregorian date).
 * Used as the key of every per-day series, for interval bounds and for screening
 * answer dates.
 * @example "2026-01-05"
 */
export type CalendarDate = string;

/**
 * A FHIR date of year, month or day precision: YYYY, YYYY-MM or YYYY-MM-DD, from
 * 1900 to 2150. Used for patient birth date, condition onset and procedure dates.
 * @example "2019"
 * @example "2023-05"
 * @example "2021-11-30"
 */
export type HistoryDate = string;

/**
 * A local time of day with its UTC offset: "HH:MM±HH:MM", or "HH:MM:SS±HH:MM"
 * when the seconds were recorded and are not 00. The offset has hours at most 14
 * and minutes 00, 15, 30 or 45, and is never "-00:00" (write "+00:00").
 * @example "07:30-05:00"
 * @example "22:15:42+01:00"
 */
export type TimeOfDay = string;

/**
 * An ISO-8601 instant with calendar date (2000-01-01 to 2099-12-31), time of day,
 * optional non-zero seconds and quarter-hour UTC offset: "YYYY-MM-DDTHH:MM±HH:MM"
 * or "YYYY-MM-DDTHH:MM:SS±HH:MM". Never "Z" and never "-00:00". Canonical form
 * omits ":00" seconds; FHIR `Bundle.timestamp` writes seconds.
 * @example "2026-12-04T14:30-06:00"
 * @example "2026-12-04T14:30:15+00:00"
 */
export type IsoInstant = string;

/**
 * One entry of a per-day series: a value, with the time of day when the source app
 * recorded one. Used only when a date cannot be written in the plain form: when an
 * entry has a time, when a single-valued series has more than one entry that date,
 * or when an item of a set repeats. In a set series each entry holds one item.
 * Entries are what was recorded: identical entries and entries that disagree are
 * all carried, each its own fact, never merged.
 */
export interface Entry<T> {
  /** The value: what the plain form would hold (for a set series, one item). */
  value: T;
  /** The time of day of this entry. Not recorded: null or absent (day precision). */
  time?: TimeOfDay | null;
}

/**
 * One date of a single-valued series: the value itself when the date has one entry
 * without a time (the plain form), otherwise the date's entries (see `Entry`), in
 * canonical order: entries without a time first, then by instant.
 */
export type Day<T> = T | Entry<T>[];

/**
 * One date of a set series: the set of items when no item has a time and none
 * repeats (the plain form), otherwise one entry per item occurrence (see `Entry`).
 */
export type DaySet<T> = T[] | Entry<T>[];

/** A sparse map from calendar date YYYY-MM-DD to a recorded single-valued day (omitted dates are not recorded). */
export type DateMap<T> = Record<CalendarDate, Day<T>>;

/** A sparse map from calendar date YYYY-MM-DD to a recorded set day (omitted dates or [] are not recorded). */
export type DateSetMap<T> = Record<CalendarDate, DaySet<T>>;

/** A built-in value name or, as an escape, any concept. */
export type Coded<T extends string> = T | ConceptKey;

/** Optional identity: deliberately small. An empty object means no identity. */
export interface PatientInfo {
  /**
   * Family name. Not recorded: absent or null.
   * @maxLength 64
   */
  family?: string | null;
  /**
   * Given names, in order. Not recorded: absent, null or [].
   * Each 1-64 characters.
   * @maxItems 3
   */
  given?: string[] | null;
  /**
   * Birth date, from 1900 to 2150. A year alone is enough to give age without
   * identity. Not recorded: absent or null.
   */
  birthDate?: HistoryDate | null;
}

/** The exporting app, shown as the source device of every observation. */
export interface Source {
  /**
   * The app's name as users know it, 1-64 characters.
   * @maxLength 64
   * @example "FertilityApp"
   */
  name: string;
  /**
   * The app's version, 1-32 characters. Not recorded: absent or null.
   * @maxLength 32
   */
  version?: string | null;
}

/** A condition the person reports. */
export interface ConditionEntry {
  /** The condition. Built-ins: `BuiltinCondition`; any other concept is an escape. */
  code: ConceptKey;
  /** What the person says about it now. Not stated: absent or null. */
  status?: ConditionStatus | null;
  /** When it started, as precisely as the person says (1900-2150). Not stated: absent or null. */
  onset?: HistoryDate | null;
}

/** Built-in disturbance/exclusion reason on a BBT or skinTemp reading. */
export type ExcludeReason =
  /** Fever or acute febrile illness. */
  | "fever"
  /** Alcohol consumption the previous evening. */
  | "alcohol"
  /** Poor, broken, or unusually short sleep. */
  | "poor-sleep"
  /** Woke significantly later (or earlier) than usual. */
  | "late-wake"
  /** Travel or time-zone shift. */
  | "travel"
  /** Acute stress. */
  | "stress"
  /** Medication affecting basal temperature. */
  | "medication"
  /** Other unspecified disturbance. */
  | "other";

/** One temperature reading with optional time and optional disturbance/exclusion flag. */
export interface TempEntry {
  /** Temperature in natural degrees of the series unit, at most 2 decimal places (e.g. 36.52). */
  value: number;
  /** The time of day of this reading. Not recorded: null or absent. */
  time?: TimeOfDay | null;
  /** True when the user or app marked this reading disturbed/excluded from thermal-shift interpretation. */
  excluded?: boolean | null;
  /** Optional coded reason for exclusion (only allowed when excluded is true). */
  excludeReason?: ExcludeReason | ConceptKey | null;
}

/** One date of a temperature series: plain natural degrees, or TempEntry[] when timed, excluded, or repeated. */
export type TempDay = number | TempEntry[];

/** Basal body temperature readings (0.01 °C / 0.01 °F precision, distinct from LOINC 8310-5 general body temperature). */
export interface Bbt {
  /** Unit of every reading. */
  unit: TemperatureUnit;
  /**
   * Readings by calendar date, in natural degrees of `unit` (at most 2 decimal
   * places, e.g. 36.52). Cel 34-42, [degF] 93-107.6. Omitted dates: not recorded.
   */
  values?: Record<CalendarDate, TempDay> | null;
}

/** Wearable nightly temperature from one device. */
export interface SkinTemp {
  /** Whether values are deviations from the device's baseline or absolute temperatures. */
  kind: SkinTempKind;
  /** Unit of every value. For a deviation, a temperature difference in this unit. */
  unit: TemperatureUnit;
  /**
   * Readings by wake date, in natural degrees of `unit` (at most 2 decimal places,
   * e.g. -0.31). Deviation: Cel -5..5, [degF] -9..9. Absolute: Cel 25..40,
   * [degF] 77..104. Omitted dates: not recorded.
   */
  values?: Record<CalendarDate, TempDay> | null;
}

/** Exact positive decimal medication dose in a UCUM unit. */
export interface MedDose {
  /**
   * Strictly positive decimal dose below 1,000,000,000, with at most 6 decimal
   * places (e.g. 400, 12.5).
   * @minimum 0.000001
   * @maximum 999999999.999999
   */
  value: number;
  /**
   * UCUM unit code (printable ASCII, no spaces, e.g. "mg", "ug", "mL", "[iU]").
   * @maxLength 64
   * @example "mg"
   */
  unit: string;
}

/** One medication on one date. */
export interface MedEntry {
  /** The product. Built-ins: `BuiltinMedication`; any other concept is an escape. */
  code: ConceptKey;
  /** Whether it was taken that day. */
  status: MedStatus;
  /** Optional exact dose taken (maps to MedicationStatement.dosage[0].doseAndRate[0].doseQuantity). */
  dose?: MedDose | null;
}

/** A state over a range of calendar dates. */
export type Interval = BuiltinInterval | CodedInterval;

/** A built-in state over a range of calendar dates. */
export interface BuiltinInterval {
  /** Which state. */
  kind: IntervalKind;
  /** First calendar date. */
  start: CalendarDate;
  /** Last calendar date (inclusive), not before `start`. */
  end: CalendarDate;
}

/** Any other state: an observation code and a coded value, over a range of calendar dates. */
export interface CodedInterval {
  /**
   * What is observed (an Observation code), e.g. LOINC 8659-5 "Birth control
   * method". Not a built-in per-day series code and not an R4 vital-sign code.
   */
  code: ConceptKey;
  /** The state, e.g. "http://loinc.org|LA27913-5" (diaphragm or cervical cap). */
  value: ConceptKey;
  /** First calendar date. */
  start: CalendarDate;
  /** Last calendar date (inclusive), not before `start`. */
  end: CalendarDate;
}

/** A procedure on a date. */
export type Procedure = BuiltinProcedure | CodedProcedure;

/** A built-in procedure. */
export interface BuiltinProcedure {
  /** Which procedure. */
  kind: ProcedureKind;
  /** When: YYYY, YYYY-MM or YYYY-MM-DD (1900-2150). */
  date: HistoryDate;
  /** The time of day, allowed only when `date` is a full YYYY-MM-DD. Not recorded: null or absent. */
  time?: TimeOfDay | null;
}

/** Any other procedure. */
export interface CodedProcedure {
  /** The procedure concept. */
  code: ConceptKey;
  /** When: YYYY, YYYY-MM or YYYY-MM-DD (1900-2150). */
  date: HistoryDate;
  /** The time of day, allowed only when `date` is a full YYYY-MM-DD. Not recorded: null or absent. */
  time?: TimeOfDay | null;
}

/** A screening question answered on a calendar date. */
export interface Answer {
  /** Which question. */
  question: Question;
  /** The calendar date the person answered. */
  date: CalendarDate;
  /**
   * The answer: for a coded question its answer name (or any concept as an
   * escape), for a numeric question an integer in the question's range. See `Question`.
   */
  value: string | number;
  /** The time of day of the answer. Not recorded: null or absent. */
  time?: TimeOfDay | null;
}

/** A per-day series without a built-in slot. */
export type CustomSeries = CustomBooleanSeries | CustomCodedSeries | CustomQuantitySeries | CustomComponentsSeries;

/** Yes / no by date (also events: only `true`). */
export interface CustomBooleanSeries {
  /**
   * The Observation code. Not a built-in series code. An R4 vital-sign code makes
   * the series a vital sign (category vital-signs); a code with its own R4 profile
   * needs that profile's unit (`VITAL_SIGN_PROFILES`).
   */
  code: ConceptKey;
  /** The value shape. */
  shape: "boolean";
  /** By calendar date: true or false (explicit negative). Omitted dates: not recorded. */
  values?: DateMap<boolean> | null;
}

/** A set of concepts by date: categorical, ordinal or multi-select alike. */
export interface CustomCodedSeries {
  /**
   * The Observation code. Not a built-in series code. An R4 vital-sign code makes
   * the series a vital sign (category vital-signs); a code with its own R4 profile
   * needs that profile's unit (`VITAL_SIGN_PROFILES`).
   */
  code: ConceptKey;
  /** The value shape. */
  shape: "coded";
  /**
   * By calendar date, the concepts that apply (each one fact). Omitted dates (or
   * []): not recorded. Level order is not carried, so labels should state the rank
   * ("3 of 5").
   */
  values?: DateSetMap<ConceptKey> | null;
}

/** A natural decimal quantity by date in a UCUM unit (at most 6 decimal places). */
export interface CustomQuantitySeries {
  /**
   * The Observation code. Not a built-in series code. An R4 vital-sign code makes
   * the series a vital sign (category vital-signs); a code with its own R4 profile
   * needs that profile's unit (`VITAL_SIGN_PROFILES`).
   */
  code: ConceptKey;
  /** The value shape. */
  shape: "quantity";
  /**
   * UCUM unit code (printable ASCII, no spaces).
   * @maxLength 64
   * @example "mg"
   * @example "{steps}"
   */
  unit: string;
  /**
   * By calendar date, a natural decimal number below 1,000,000,000 in magnitude
   * with at most 6 decimal places. Omitted dates: not recorded. 0 is a value.
   * @minimum -999999999.999999
   * @maximum 999999999.999999
   */
  values?: DateMap<number> | null;
}

/**
 * A reading of several components by date, written as one Observation with a
 * `component` per recorded value and no value of its own (blood pressure:
 * 85354-9 with 8480-6 and 8462-4 in mm[Hg]). Nothing here is specific to blood
 * pressure: any code may have components.
 */
export interface CustomComponentsSeries {
  /**
   * The Observation code. Not a built-in series code. An R4 vital-sign code makes
   * the series a vital sign (category vital-signs); 85354-9 must be a components
   * series whose 8480-6 and 8462-4 components are quantities in mm[Hg].
   */
  code: ConceptKey;
  /** The value shape. */
  shape: "components";
  /**
   * The components, each with its own code and value shape. Codes differ. The
   * canonical order is the concepts' canonical order (the Bundle carries no
   * order); a component with no value on any date is dropped.
   * @maxItems 16
   */
  components: CustomComponent[];
  /**
   * By calendar date, the reading: one entry per component, in the order of
   * `components`, each the component's value or null (that component not
   * recorded). Omitted dates: not recorded. A plain reading whose every entry is
   * null is dropped.
   */
  values?: DateMap<ComponentValue[]> | null;
}

/** One component of a `CustomComponentsSeries`: the value shapes of a custom series, one value per reading. */
export type CustomComponent = CustomBooleanComponent | CustomCodedComponent | CustomQuantityComponent;

/** A yes / no component (valueBoolean). */
export interface CustomBooleanComponent {
  /** The component code. */
  code: ConceptKey;
  /** The value shape. */
  shape: "boolean";
}

/** A coded component: one concept per reading (valueCodeableConcept). */
export interface CustomCodedComponent {
  /** The component code. */
  code: ConceptKey;
  /** The value shape. */
  shape: "coded";
}

/** A decimal quantity component in a UCUM unit (valueQuantity, at most 6 decimal places). */
export interface CustomQuantityComponent {
  /** The component code. */
  code: ConceptKey;
  /** The value shape. */
  shape: "quantity";
  /**
   * UCUM unit code (printable ASCII, no spaces). In a vital-sign series, one of the
   * units the R4 vital-signs profile allows for components (`UCUM_VITALS_COMMON`).
   * @maxLength 64
   * @example "mm[Hg]"
   */
  unit: string;
}

/**
 * One component's value in a reading: a boolean, a concept key or a natural
 * decimal number (at most 6 decimal places), by the component's shape; null when
 * not recorded.
 */
export type ComponentValue = boolean | ConceptKey | number | null;

/* ======================================================================== */
/* Enumerations                                                              */
/* ======================================================================== */

/** Menstrual bleeding on one day: the legal combinations of bleeding and flow. */
export type Bleeding =
  /** Explicitly no bleeding. */
  | "no-bleeding"
  /** Explicitly no bleeding, logged on a flow scale's "none" option. */
  | "flow-none"
  /** Bleeding, amount not recorded. */
  | "bleeding"
  /** Bleeding, flow category spotting (also bleeding between periods with no amount). */
  | "spotting"
  /** Bleeding, flow category light. */
  | "light"
  /** Bleeding, flow category moderate (medium). */
  | "moderate"
  /** Bleeding, flow category heavy. */
  | "heavy";

/** Cervical mucus, as self-observed. */
export type Mucus =
  /** No mucus; feels dry. */
  | "dry"
  /** Sticky, tacky or crumbly. */
  | "sticky"
  /** Creamy, lotion-like. */
  | "creamy"
  /** Watery, wet. */
  | "watery"
  /** Clear and stretchy, like raw egg white. */
  | "egg-white";

/** LH (ovulation) urine test result. */
export type OvulationTest =
  /** No surge detected. */
  | "negative"
  /** LH surge detected (a positive test). */
  | "lh-surge"
  /** Estrogen rise detected (high fertility on two-hormone tests). */
  | "estrogen-surge"
  /** The result could not be read. */
  | "indeterminate";

/** A urine test result (progesterone or pregnancy). */
export type TestResult =
  /** Negative. */
  | "negative"
  /** Positive. */
  | "positive"
  /** The result could not be read. */
  | "indeterminate";

/** Sexual intercourse on one day. */
export type Sex =
  /** Explicitly no intercourse. */
  | "none"
  /** Intercourse with protection (e.g. a condom). */
  | "protected"
  /** Intercourse without protection. */
  | "unprotected"
  /** Intercourse, protection not recorded. */
  | "unspecified";

/** Mood valence, 7 points (Apple HealthKit State of Mind). */
export type Mood =
  /** 1 of 7. */
  | "very-unpleasant"
  /** 2 of 7. */
  | "unpleasant"
  /** 3 of 7. */
  | "slightly-unpleasant"
  /** 4 of 7, neither pleasant nor unpleasant. */
  | "neutral"
  /** 5 of 7. */
  | "slightly-pleasant"
  /** 6 of 7. */
  | "pleasant"
  /** 7 of 7. */
  | "very-pleasant";

/** Energy, 4 points (Clue). */
export type Energy =
  /** 1 of 4. */
  | "exhausted"
  /** 2 of 4. */
  | "low"
  /** 3 of 4. */
  | "high"
  /** 4 of 4. */
  | "energized";

/** Contraceptive pill log for one day. */
export type PillLog =
  /** The pill was taken. */
  | "taken"
  /** The pill was missed (explicit negative). */
  | "missed";

/** Whether a medication was taken on a day. */
export type MedStatus =
  /** Taken. */
  | "taken"
  /** Explicitly not taken (a missed dose). */
  | "not-taken";

/** Temperature unit (UCUM). */
export type TemperatureUnit =
  /** Degrees Celsius. */
  | "Cel"
  /** Degrees Fahrenheit. */
  | "[degF]";

/** What a wearable temperature value means. */
export type SkinTempKind =
  /** Difference from the device's own baseline (Oura, Fitbit, Garmin); signed. */
  | "deviation"
  /** Absolute nightly skin or wrist temperature (Apple Watch, Google, Whoop). */
  | "absolute";

/** Built-in states over a range of days. Contraception values are LOINC answers to 8659-5. */
export type IntervalKind =
  /** Not using contraception (explicit negative). @code http://loinc.org|LA137-2 */
  | "none"
  /** Combined oral contraceptive pill. @code http://loinc.org|LA27908-5 */
  | "combined-pill"
  /** Progestin-only pill. @code http://loinc.org|LA27909-3 */
  | "progestin-pill"
  /** Contraceptive patch. @code http://loinc.org|LA16581-3 */
  | "patch"
  /** Vaginal ring. @code http://loinc.org|LA27911-9 */
  | "ring"
  /** Injectable contraceptive. @code http://loinc.org|LA27907-7 */
  | "injection"
  /** Contraceptive implant. @code http://loinc.org|LA27901-0 */
  | "implant"
  /** Hormonal (progestin) IUD. @code http://loinc.org|LA27902-8 */
  | "hormonal-iud"
  /** Copper IUD. @code http://loinc.org|LA27903-6 */
  | "copper-iud"
  /** IUD, type not recorded. @code http://loinc.org|LA27904-4 */
  | "iud-unspecified"
  /** Male condom. @code http://loinc.org|LA27912-7 */
  | "condom"
  /** Fertility awareness-based method. @code http://loinc.org|LA27918-4 */
  | "fertility-awareness"
  /** Lactational amenorrhea method. @code http://loinc.org|LA27919-2 */
  | "lactational-amenorrhea"
  /** Pregnant (LOINC 82810-3). @code http://loinc.org|LA15173-0 */
  | "pregnant"
  /** Breastfeeding (LOINC 63895-7). @code http://loinc.org|LA29252-6 */
  | "lactating";

/** Built-in procedures (SNOMED CT). */
export type ProcedureKind =
  /** Insertion of an intrauterine device. @code 65200003 */
  | "iud-insertion"
  /** Removal of an intrauterine device. @code 1263416007 */
  | "iud-removal"
  /** Insertion of a contraceptive implant. @code 169553002 */
  | "implant-insertion"
  /** Removal of a contraceptive implant. @code 301807007 */
  | "implant-removal"
  /** Emergency contraception taken. @code 1372819003 */
  | "emergency-contraception"
  /** Hysterectomy: afterwards absent bleeding is not amenorrhea or menopause. @code 236886002 */
  | "hysterectomy"
  /** Endometrial ablation: afterwards little or no bleeding is expected. @code 265060005 */
  | "endometrial-ablation"
  /** Oophorectomy (one ovary or unspecified). @code 83152002 */
  | "oophorectomy"
  /** Bilateral oophorectomy: surgical menopause. @code 76876009 */
  | "bilateral-oophorectomy"
  /** Myomectomy (fibroid removal). @code 42010004 */
  | "myomectomy"
  /** Dilation and curettage. @code 11401008 */
  | "d-and-c"
  /** Endometrial polypectomy. @code 236884004 */
  | "polypectomy"
  /** Uterine artery embolization. @code 312138002 */
  | "uterine-artery-embolization";

/** A reported condition's status, as the person states it. */
export type ConditionStatus =
  /** The person has it now. */
  | "active"
  /** The person had it and it is over (explicit negative for now). */
  | "resolved";

/* ======================================================================== */
/* Screening questions                                                       */
/* ======================================================================== */

/**
 * Screening questions (LOINC). A coded question's `value` is one of its answer
 * names (or any concept); a numeric question's `value` is an integer.
 */
export type Question =
  /** Usual cycle length over the last year. Answer: `UsualCycleLength`. @code http://loinc.org|64700-8 */
  | "usual-cycle-length"
  /** Number of periods per year. Answer: integer 0-100 (unit /a). @code http://loinc.org|92656-8 @minimum 0 @maximum 100 */
  | "periods-per-year"
  /** Periods missed over the past 3 months. Answer: integer 0-3. @code http://loinc.org|65930-0 @minimum 0 @maximum 3 */
  | "missed-periods-3-months"
  /** Had a period within the last year. Answer: `YesNo`. @code http://loinc.org|63889-0 */
  | "period-in-last-year"
  /** Periods stopped permanently. Answer: `PeriodsStopped`. @code http://loinc.org|64701-6 */
  | "periods-stopped"
  /** Age in years when periods stopped. Answer: integer 0-100. @code http://loinc.org|64702-4 @minimum 0 @maximum 100 */
  | "age-periods-stopped"
  /** Age in years at the first period. Answer: integer 0-100. @code http://loinc.org|63888-2 @minimum 0 @maximum 100 */
  | "age-at-menarche";

/** Answers to "usual-cycle-length". */
export type UsualCycleLength =
  /** Less than 21 days. @code http://loinc.org|LA14649-0 */
  | "<21"
  /** 21-25 days. @code http://loinc.org|LA14650-8 */
  | "21-25"
  /** 26-32 days. @code http://loinc.org|LA14651-6 */
  | "26-32"
  /** 33-35 days. @code http://loinc.org|LA14652-4 */
  | "33-35"
  /** 36-90 days. @code http://loinc.org|LA14653-2 */
  | "36-90"
  /** More than 90 days. @code http://loinc.org|LA14654-0 */
  | ">90"
  /** Too variable to say. @code http://loinc.org|LA14655-7 */
  | "too-variable"
  /** Don't know. @code http://loinc.org|LA12688-0 */
  | "dont-know";

/** Answers to "period-in-last-year". */
export type YesNo =
  /** Yes. @code http://loinc.org|LA33-6 */
  | "yes"
  /** No (explicit negative). @code http://loinc.org|LA32-8 */
  | "no";

/** Answers to "periods-stopped". */
export type PeriodsStopped =
  /** Yes, no menstrual periods. @code http://loinc.org|LA14656-5 */
  | "yes-no-periods"
  /** Yes, but has periods now due to female hormones. @code http://loinc.org|LA14657-3 */
  | "yes-hormones"
  /** No. @code http://loinc.org|LA32-8 */
  | "no"
  /** Not sure. @code http://loinc.org|LA12693-0 */
  | "not-sure";

/* ======================================================================== */
/* Built-in concept tables (shortcuts; any other concept is an escape)       */
/* ======================================================================== */

/** Built-in symptoms (SNOMED CT unless noted); the first 14 are the starter set of the Period Tracking guide the design started from. */
export type BuiltinSymptom =
  /** Menstrual cramp. */
  | "431416001"
  /** Backache. */
  | "161891005"
  /** Headache. */
  | "25064002"
  /** Migraine. */
  | "37796009"
  /** Stomach ache. */
  | "271681002"
  /** Nausea. */
  | "422587007"
  /** Breast tenderness. */
  | "55222007"
  /** Ovulation pain. */
  | "43548008"
  /** Fatigue. */
  | "84229001"
  /** Abdominal bloating. */
  | "116289008"
  /** Depressed mood. */
  | "366979004"
  /** Feeling irritable. */
  | "55929007"
  /** Stress. */
  | "73595000"
  /** Dyspareunia. */
  | "71315007"
  /** Acne. */
  | "11381005"
  /** Pain in pelvis. */
  | "30473006"
  /** Low back pain. */
  | "279039007"
  /** Pain of breast. */
  | "53430007"
  /** Mood swings. */
  | "18963009"
  /** Anxiety. */
  | "48694002"
  /** Diarrhea. */
  | "62315008"
  /** Constipation. */
  | "14760008"
  /** Dizziness. */
  | "404640003"
  /** Craving for food or drink. */
  | "248132003"
  /** Passing clots vaginally. */
  | "289532003"
  /** Hot flash (cause not stated); a proposed code. */
  | "https://joshuamandel.com/shc2-poc/CodeSystem/cycle-log|hot-flash"
  /** Night sweats. */
  | "42984000"
  /** Insomnia. */
  | "193462001"
  /** Vaginal dryness. */
  | "31908003"
  /** Palpitations. */
  | "80313002"
  /** Urinary incontinence. */
  | "165232002"
  /** Memory lapses. */
  | "225038006"
  /** Alopecia (hair loss). */
  | "56317004"
  /** Increased libido. */
  | "58436003"
  /** Reduced libido. */
  | "8357008";

/** Built-in medications (SNOMED CT medicinal products). */
export type BuiltinMedication =
  /** Ibuprofen-containing product. */
  | "38268001"
  /** Naproxen-containing product. */
  | "11847009"
  /** Acetaminophen-containing product. */
  | "90332006"
  /** Mefenamic acid-containing product. */
  | "34364009"
  /** Tranexamic acid-containing product. */
  | "109006003"
  /** Iron-containing product. */
  | "30729008"
  /** Folic acid-containing product. */
  | "6247001";

/** Built-in conditions (SNOMED CT), pending clinical review: the main explanations of a bleeding pattern. */
export type BuiltinCondition =
  /** Polycystic ovary syndrome. */
  | "237055002"
  /** Uterine leiomyoma (fibroids). */
  | "95315005"
  /** Uterine adenomyosis. */
  | "784314006"
  /** Endometrial polyp. */
  | "1237359009"
  /** Endometriosis. */
  | "129103003"
  /** von Willebrand disorder. */
  | "128105004"
  /** Blood coagulation disorder. */
  | "64779008"
  /** Iron deficiency anemia. */
  | "87522002"
  /** Hypothyroidism. */
  | "40930008"
  /** Hyperthyroidism. */
  | "34486009"
  /** Hyperprolactinemia. */
  | "237662005"
  /** Premature ovarian insufficiency. */
  | "237788002"
  /** Hypothalamic amenorrhea. */
  | "237120002"
  /** Perimenopausal state. */
  | "161541000119104"
  /** Postmenopausal state. */
  | "76498008";
