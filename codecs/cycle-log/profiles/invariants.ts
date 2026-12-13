/**
 * invariants.ts — the rules the profiles state as FHIRPath invariants, each with a
 * hand-coded TypeScript check of the same rule for the zero-dependency checker.
 *
 * The FHIRPath and the TypeScript are two spellings of one rule; both are built
 * from the same vocab/model constants. The checker evaluates an invariant only
 * when a generated StructureDefinition carries its key, so which rules apply to
 * what is driven by the profiles. The HL7 validator evaluates the FHIRPath
 * (validate.ts); the tests compare its verdicts with these checks.
 *
 * Rules a FHIRPath invariant cannot state without lexical variables (pairwise
 * overlap, per-series grouping of components) are not here: PROFILES.md lists
 * them as residual rules.
 */
import { localAddressIssue } from "../../../src/local-address.ts";
import {
  BBT_RANGE, BUILTIN_CONCEPTS, BUILTIN_DISPLAY, CONDITION_STATUS_DISPLAY, EXCLUDED_COMP, EXCLUDE_REASON_COMP, LIMITS, MAX_DATE, MAX_DAYS, MAX_FACTS, MAX_HISTORY_YEAR, MIN_DATE, MIN_HISTORY_YEAR,
  OBS, QUESTIONS, QUESTION_NAMES, R4_VITAL_SIGN_CODES, RESERVED_SERIES_CODES, SKIN_TEMP_RANGE, SYS, UCUM_VITALS_COMMON, VITAL_SIGNS, VITAL_SIGN_PROFILES,
  WELL_KNOWN_SYSTEMS, addDays, dayDiff, isDate, parseConcept,
} from "../model-lib.ts";
import { SUBSETTED } from "../to-bundle.ts";

type Json = any;
export interface Ctx { res: Json; bundle: Json | null }
export interface Invariant { key: string; human: string; expression: string; check: (c: Ctx) => boolean }

/* ---- FHIRPath spelling helpers ---- */
/** A FHIRPath string literal. */
export const lit = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const list = (xs: string[]) => `(${xs.map(lit).join(" | ")})`;
const sysCode = (k: string) => { const { system, code } = parseConcept(k); return `${system}|${code}`; };
/** "system|code" of a CodeableConcept's coding at `p` (a FHIRPath path), or "|text" when text-only, for `in` and equality tests. */
const keyOf = (p: string) => `iif(${p}.coding.exists(), ${p}.coding.system & '|' & ${p}.coding.code, '|' & ${p}.text)`;
const codeIs = (c: { system: string; code: string }, p = "code") => `${p}.coding.where(system = ${lit(c.system)} and code = ${lit(c.code)}).exists()`;
const isObs = (c: { system: string; code: string }) => `ofType(Observation).where(${codeIs(c)})`;

/* ---- TypeScript helpers ---- */
const k = (c: Json) => `${c?.system}|${c?.code}`;
const ccKey = (cc: Json) => (cc?.coding?.length === 1 ? k(cc.coding[0]) : typeof cc?.text === "string" ? `|${cc.text}` : null);
const is = (r: Json, c: { system: string; code: string }) => r?.resourceType === "Observation" && ccKey(r.code) === k(c);
const resources = (b: Json): Json[] => (b?.entry ?? []).map((e: Json) => e?.resource).filter(Boolean);
const obsOf = (b: Json) => resources(b).filter((r) => r.resourceType === "Observation");
const distinct = (xs: string[]) => new Set(xs).size === xs.length;
const day = (s: unknown) => String(s).slice(0, 10);
/** Every Coding in a JSON tree: the members of `coding` and `tag` arrays. */
function codings(v: Json, out: Json[] = []): Json[] {
  if (Array.isArray(v)) v.forEach((x) => codings(x, out));
  else if (v && typeof v === "object") for (const [key, x] of Object.entries(v)) {
    if ((key === "coding" || key === "tag") && Array.isArray(x)) out.push(...x.filter((c) => c && typeof c === "object"));
    codings(x, out);
  }
  return out;
}
const CC_KEYS = new Set(["code", "valueCodeableConcept", "medicationCodeableConcept", "clinicalStatus", "category"]);
/** Every CodeableConcept in a JSON tree (not `Bundle.meta.tag`, which is a Coding[]). */
function codeableConcepts(v: Json, out: Json[] = []): Json[] {
  if (Array.isArray(v)) v.forEach((x) => codeableConcepts(x, out));
  else if (v && typeof v === "object") for (const [key, x] of Object.entries(v)) {
    if (CC_KEYS.has(key) && x && typeof x === "object") {
      if (Array.isArray(x)) x.forEach((y) => { if (y && typeof y === "object") out.push(y); });
      else out.push(x);
    }
    codeableConcepts(x, out);
  }
  return out;
}

/* ---- shared value sets of strings ---- */
const SYS_KEYS = (keys: Iterable<string>) => [...keys].map(sysCode).sort();
export const RESERVED = SYS_KEYS(RESERVED_SERIES_CODES);
export const VITAL = SYS_KEYS(R4_VITAL_SIGN_CODES);
/** Built-in concepts: they never carry an escape display or text (only fixed displays where positioned). */
export const BUILTIN_KEYS = SYS_KEYS(BUILTIN_CONCEPTS);
const BUILTIN_KEY_SET = new Set(BUILTIN_KEYS);
/** Built-in concepts outside the well-known terminologies (kept for compatibility). */
export const BUILTIN_NON_WK = SYS_KEYS([...BUILTIN_CONCEPTS].filter((c) => !WELL_KNOWN_SYSTEMS.includes(parseConcept(c).system)));
const INTERVAL_OBS = [OBS.contraception, OBS.pregnancy, OBS.lactation];
/** Built-in per-day series with at most one fact a day, and the screening questions (one answer a day). */
export const SINGLE_A_DAY = [
  ...(["bleeding", "flow", "volume", "pain", "bbt", "skinTempDeviation", "skinTempAbsolute", "mucus", "ovulationTest", "progesteroneTest", "pregnancyTest", "sex", "mood", "energy", "sleep", "pill"] as const)
    .map((n) => `${OBS[n].system}|${OBS[n].code}`),
  ...QUESTION_NAMES.map((q) => sysCode(QUESTIONS[q].code)),
];

/* ---- regular expressions (Java and ECMAScript read them alike here) ---- */
const SYSTEM_RE = "^[A-Za-z][A-Za-z0-9+.-]*:[!-{}~]+$";
const CODE_RE = "^[^\\s\\x00-\\x1f\\x7f]+( [^\\s\\x00-\\x1f\\x7f]+)*$";
const SCTID_RE = "^[1-9][0-9]{2,14}[01]0[0-9]$";
/** White space as ECMAScript trim() (model.ts labelProblem) removes it, spelled out so Java and ECMAScript agree. */
const WS = "\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
const label = (max: number) => `^[^${WS}\\x00-\\x1f\\x7f]([^\\x00-\\x1f\\x7f]{0,${max - 2}}[^${WS}\\x00-\\x1f\\x7f])?$`;
export const LABEL_RE = label(LIMITS.labelMaxChars);
const DAY_RE = "^[0-9]{4}-[0-9]{2}-[0-9]{2}$";
const PARTIAL_RE = "^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$";
/** A fact's date, with a time of day when the card has one: seconds always written, an offset, never Z. */
const TIME_SUFFIX = "T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9][+-](0[0-9]|1[0-4]):(00|15|30|45)";
const TIMED_RE = `^[0-9]{4}-[0-9]{2}-[0-9]{2}(${TIME_SUFFIX})?$`;
const INSTANT_RE = `^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])${TIME_SUFFIX}$`;
/** A procedure: a partial date, a day, or a full day with a time. */
const PERFORMED_RE = `^[0-9]{4}(-[0-9]{2}(-[0-9]{2}(${TIME_SUFFIX})?)?)?$`;
const UNIT_RE = `^[!-~]{1,${LIMITS.unitMaxChars}}$`;
const re = (s: string) => new RegExp(s, "u");
const cp = (s: string) => [...s].length;
/** At most `n` decimals, trailing zeros aside. */
const decimalsRe = (n: number) => `^-?[0-9]+(\\.[0-9]{0,${n}}0*)?$`;
/**
 * A number as a FHIRPath literal. A negative one is written (0 - n): the HL7 validator's FHIRPath engine
 * evaluates a comparison with a negative literal (value >= -9) as false (found with a skin-temperature
 * deviation of -7.81 [degF]).
 */
const num = (x: number) => (x < 0 ? `(0 - ${-x})` : String(x));
const decimalsOk = (v: unknown, n: number) => typeof v === "number" && Number.isFinite(v) && Math.abs(v * 10 ** n - Math.round(v * 10 ** n)) < 1e-6;

/** Displays fixed by built-in vocabulary (never carried as escape labels on the wire). */
export const FIXED_DISPLAY = new Set([
  ...[...BUILTIN_DISPLAY.entries()].map(([ck, d]) => `${sysCode(ck)}|${d}`),
  ...Object.entries(CONDITION_STATUS_DISPLAY).map(([c, d]) => `${SYS.conditionClinical}|${c}|${d}`),
  `${SUBSETTED.system}|${SUBSETTED.code}|${SUBSETTED.display}`,
]);

export const WK = WELL_KNOWN_SYSTEMS;

/**
 * R4 reference resolution inside a Bundle (Bundle 2.36.4.1), as the HL7 validator applies it: an
 * exact fullUrl; or a relative Type/id against the referencing entry's RESTful base (http(s)://…/Type/id).
 * A relative reference from an entry whose fullUrl is not RESTful (urn:uuid, resource:N) does not
 * resolve, nor does a version-specific one (_history: R4 matches the version against meta.versionId,
 * which the profiles do not carry), a contained one (#id), or an absolute URL that is no entry's fullUrl.
 */
export function resolveRef(bundle: Json, from: Json, ref: unknown): Json | null {
  if (typeof ref !== "string") return null;
  const entries: Json[] = bundle?.entry ?? [];
  const one = (xs: Json[]) => (xs.length === 1 ? xs[0].resource ?? null : null);
  const exact = entries.filter((e) => e.fullUrl === ref);
  if (exact.length) return one(exact);
  const m = /^([A-Z][A-Za-z]+)\/([A-Za-z0-9\-.]{1,64})$/.exec(ref);
  if (!m) return null;
  const base = /^(https?:\/\/.+\/)[A-Z][A-Za-z]+\/[A-Za-z0-9\-.]{1,64}$/.exec(String(from?.fullUrl ?? ""))?.[1];
  return base ? one(entries.filter((e) => e.fullUrl === base + ref)) : null;
}

/* ------------------------------------------------------------------ */
/* Resource-level rules                                                */
/* ------------------------------------------------------------------ */

const codingOk = (c: Json) => typeof c.system === "string" && typeof c.code === "string" && re(SYSTEM_RE).test(c.system) && cp(c.system) <= LIMITS.systemMaxChars
  && re(CODE_RE).test(c.code) && cp(c.code) <= LIMITS.codeMaxChars && (c.system !== SYS.sct || re(SCTID_RE).test(c.code));

export const RESOURCE_INVARIANTS: Invariant[] = [
  {
    key: "cy-cc",
    human: "Every CodeableConcept carries a coding, text, or both.",
    expression: "descendants().ofType(CodeableConcept).all(coding.exists() or text.exists())",
    check: ({ res }) => codeableConcepts(res).every((cc) => (Array.isArray(cc.coding) && cc.coding.length > 0) || typeof cc.text === "string"),
  },
  {
    key: "cy-coding",
    human: `Every coding is a concept key the model can hold: an absolute URI system of printable ASCII without "|" (at most ${LIMITS.systemMaxChars} characters), a code of at most ${LIMITS.codeMaxChars} characters with single spaces only between non-space characters and no control characters, and for SNOMED CT a concept-id shaped code (6-18 digits, partition 00 or 10; the check digit is not tested).`,
    expression: `descendants().ofType(Coding).all(system.matches(${lit(SYSTEM_RE)}) and system.matches('^.{1,${LIMITS.systemMaxChars}}$') and code.matches(${lit(CODE_RE)}) and code.matches('^.{1,${LIMITS.codeMaxChars}}$') and (system != ${lit(SYS.sct)} or code.matches(${lit(SCTID_RE)})))`,
    check: ({ res }) => codings(res).every(codingOk),
  },
  {
    key: "cy-label",
    human: `An escape coding display (not fixed by its position) or CodeableConcept text is allowed only on non-built-in concepts (or text-only concepts), with no leading or trailing whitespace, no control characters and at most ${LIMITS.labelMaxChars} characters.`,
    expression: `descendants().ofType(Coding).where(display.exists() and ((system & '|' & code & '|' & display) in ${list([...FIXED_DISPLAY])}).not()).all(((system & '|' & code) in ${list(BUILTIN_KEYS)}).not() and display.matches(${lit(LABEL_RE)})) and descendants().ofType(CodeableConcept).where(text.exists()).all(text.matches(${lit(LABEL_RE)}) and (coding.empty() or ((coding.system & '|' & coding.code) in ${list(BUILTIN_KEYS)}).not()))`,
    check: ({ res }) => codings(res).every((c) => c.display == null || FIXED_DISPLAY.has(`${c.system}|${c.code}|${c.display}`)
      || (!BUILTIN_KEY_SET.has(`${c.system}|${c.code}`) && typeof c.display === "string" && re(LABEL_RE).test(c.display) && cp(c.display) <= LIMITS.labelMaxChars))
      && codeableConcepts(res).every((cc) => cc.text == null
        || (typeof cc.text === "string" && re(LABEL_RE).test(cc.text) && cp(cc.text) <= LIMITS.labelMaxChars
          && (!cc.coding?.length || !BUILTIN_KEY_SET.has(`${cc.coding[0].system}|${cc.coding[0].code}`)))),
  },
  {
    key: "cy-day",
    human: "Every date of a Period is a calendar day YYYY-MM-DD, without a time.",
    expression: `effective.ofType(dateTime).all(toString().matches(${lit(DAY_RE)})) and effective.ofType(Period).all(start.toString().matches(${lit(DAY_RE)}) and end.toString().matches(${lit(DAY_RE)}))`,
    check: ({ res }) => {
      const p = res.effectivePeriod;
      return (res.effectiveDateTime == null || re(DAY_RE).test(res.effectiveDateTime)) && (p == null || (re(DAY_RE).test(p.start ?? "") && re(DAY_RE).test(p.end ?? "")));
    },
  },
  {
    key: "cy-time",
    human: "A fact is dated by its day YYYY-MM-DD, or by its day and a time of day with seconds and a UTC offset (YYYY-MM-DDTHH:MM:SS±HH:MM; offset hours at most 14, minutes 00, 15, 30 or 45, never -00:00).",
    expression: `effective.ofType(dateTime).all(toString().matches(${lit(TIMED_RE)}) and toString().endsWith('-00:00').not())`,
    check: ({ res }) => typeof res.effectiveDateTime === "string" && re(TIMED_RE).test(res.effectiveDateTime) && !res.effectiveDateTime.endsWith("-00:00"),
  },
  {
    key: "cy-instant",
    human: `An optional export timestamp is a full instant YYYY-MM-DDTHH:MM:SS±HH:MM with date in ${MIN_DATE}..${MAX_DATE}, quarter-hour UTC offset (hours at most 14), never Z and never -00:00.`,
    expression: `timestamp.all(toString().matches(${lit(INSTANT_RE)}) and toString().endsWith('-00:00').not())`,
    check: ({ res }) => res.timestamp == null || (typeof res.timestamp === "string" && re(INSTANT_RE).test(res.timestamp) && !res.timestamp.endsWith("-00:00") && isDate(res.timestamp.slice(0, 10))),
  },
  {
    key: "cy-partial-date",
    human: `A procedure date is a date of any precision (YYYY, YYYY-MM or YYYY-MM-DD), or a full day with a time of day and offset (never -00:00); a condition onset is a date of any precision without a time. Years are in ${MIN_HISTORY_YEAR}..${MAX_HISTORY_YEAR}.`,
    expression: `performed.ofType(dateTime).all(toString().matches(${lit(PERFORMED_RE)}) and toString().endsWith('-00:00').not() and toString() >= ${lit(MIN_HISTORY_YEAR)} and toString().substring(0, 4) <= ${lit(MAX_HISTORY_YEAR)}) and onset.ofType(dateTime).all(toString().matches(${lit(PARTIAL_RE)}) and toString() >= ${lit(MIN_HISTORY_YEAR)} and toString().substring(0, 4) <= ${lit(MAX_HISTORY_YEAR)})`,
    check: ({ res }) => (res.performedDateTime == null || (re(PERFORMED_RE).test(res.performedDateTime) && !res.performedDateTime.endsWith("-00:00") && res.performedDateTime >= MIN_HISTORY_YEAR && res.performedDateTime.slice(0, 4) <= MAX_HISTORY_YEAR))
      && (res.onsetDateTime == null || (re(PARTIAL_RE).test(res.onsetDateTime) && res.onsetDateTime >= MIN_HISTORY_YEAR && res.onsetDateTime.slice(0, 4) <= MAX_HISTORY_YEAR)),
  },
  {
    key: "cy-birthdate",
    human: `The birth date year is in ${MIN_HISTORY_YEAR}..${MAX_HISTORY_YEAR}.`,
    expression: `birthDate.all(toString() >= ${lit(MIN_HISTORY_YEAR)} and toString().substring(0, 4) <= ${lit(MAX_HISTORY_YEAR)})`,
    check: ({ res }) => res.birthDate == null || (String(res.birthDate) >= MIN_HISTORY_YEAR && String(res.birthDate).slice(0, 4) <= MAX_HISTORY_YEAR),
  },
  {
    key: "cy-patient-id",
    human: "A Patient with no name and no birth date (the identity-free Patient) carries an id, so that it is not empty (R4 bdl-5); the id says nothing.",
    expression: "name.exists() or birthDate.exists() or id.exists()",
    check: ({ res }) => res.name != null || res.birthDate != null || res.id != null,
  },
  {
    key: "cy-name-text",
    human: `Names and the source app's name and version have no leading or trailing whitespace and no control characters (lengths are maxLength).`,
    expression: `(name.family | name.given | deviceName.name | version.value).all(matches(${lit(label(1000))}))`,
    check: ({ res }) => [res.name?.[0]?.family, ...(res.name?.[0]?.given ?? []), res.deviceName?.[0]?.name, res.version?.[0]?.value]
      .every((v) => v == null || (typeof v === "string" && re(label(1000)).test(v))),
  },
  {
    key: "cy-name-part",
    human: "A name has a family name or at least one given name.",
    expression: "name.all(family.exists() or given.exists())",
    check: ({ res }) => (res.name ?? []).every((n: Json) => n.family != null || n.given != null),
  },
  {
    key: "cy-quantity-unit",
    human: "Every quantity's human-readable unit is its UCUM code, which is printable ASCII without spaces.",
    expression: `descendants().ofType(Quantity).all(unit = code and code.matches(${lit(UNIT_RE)}))`,
    check: ({ res }) => quantities(res).every((q) => q.unit === q.code && typeof q.code === "string" && re(UNIT_RE).test(q.code)),
  },
  {
    key: "cy-integer",
    human: "The value is a whole number (the model holds integers here).",
    expression: `value.ofType(Quantity).value.all(toString().matches(${lit(decimalsRe(0))}))`,
    check: ({ res }) => decimalsOk(res.valueQuantity?.value, 0),
  },
  {
    key: "cy-hundredths",
    human: "A temperature has at most two decimals.",
    expression: `value.ofType(Quantity).value.all(toString().matches(${lit(decimalsRe(2))}))`,
    check: ({ res }) => decimalsOk(res.valueQuantity?.value, 2),
  },
  {
    key: "cy-bbt-range",
    human: `A BBT reading is in the model's range for its unit: ${Object.entries(BBT_RANGE).map(([u, [a, b]]) => `${u} ${a}-${b}`).join(", ")}.`,
    expression: rangeByUnit(BBT_RANGE),
    check: ({ res }) => inRange(res.valueQuantity, BBT_RANGE),
  },
  ...(Object.keys(SKIN_TEMP_RANGE) as (keyof typeof SKIN_TEMP_RANGE)[]).map((kind): Invariant => ({
    key: `cy-skin-${kind}-range`,
    human: `A ${kind} skin temperature is in the model's range for its unit: ${Object.entries(SKIN_TEMP_RANGE[kind]).map(([u, [a, b]]) => `${u} ${a} to ${b}`).join(", ")}.`,
    expression: rangeByUnit(SKIN_TEMP_RANGE[kind]),
    check: ({ res }) => inRange(res.valueQuantity, SKIN_TEMP_RANGE[kind]),
  })),
  {
    key: "cy-decimals",
    human: `A custom quantity has at most ${LIMITS.quantityMaxScale} decimals and a magnitude below ${LIMITS.quantityLimit.toLocaleString("en-US")}.`,
    expression: `(value.ofType(Quantity) | component.value.ofType(Quantity)).value.all(toString().matches(${lit(decimalsRe(LIMITS.quantityMaxScale))}) and $this < ${LIMITS.quantityLimit} and $this > ${num(-LIMITS.quantityLimit)})`,
    check: ({ res }) => quantities(res).every((q) => decimalsOk(q.value, LIMITS.quantityMaxScale) && Math.abs(q.value) < LIMITS.quantityLimit),
  },
  {
    key: "cy-not-reserved",
    human: "A custom series or custom interval does not use a built-in series code or a screening question's code (those facts are carried by the built-in).",
    expression: `(${keyOf("code")} in ${list(RESERVED)}).not()`,
    check: ({ res }) => !RESERVED.includes(ccKey(res.code) ?? ""),
  },
  {
    key: "cy-interval-not-vital",
    human: "A custom interval does not use an R4 vital-sign code.",
    expression: `(${keyOf("code")} in ${list(VITAL)}).not()`,
    check: ({ res }) => !VITAL.includes(ccKey(res.code) ?? ""),
  },
  {
    key: "cy-vital-category",
    human: "A custom series fact carries the vital-signs category exactly when its code is an R4 vital-sign code (the LOINC codes for which the HL7 validator applies an R4 vital-signs profile).",
    expression: `category.exists() = (${keyOf("code")} in ${list(VITAL)})`,
    check: ({ res }) => (res.category != null) === VITAL.includes(ccKey(res.code) ?? ""),
  },
  {
    key: "cy-vital-shape",
    human: `A custom series whose code has its own R4 vital-signs profile has that profile's shape: ${Object.entries(VITAL_SIGN_PROFILES).map(([c, p]) => `${parseConcept(c).code} ${p.units ? `a quantity in ${p.units.join(" or ")}` : `components ${Object.entries(p.components!).map(([kc, us]) => `${parseConcept(kc).code} in ${us.join(" or ")}`).join(", ")}`}`).join("; ")}; any quantity component of a vital-sign series is in ${UCUM_VITALS_COMMON.join(", ")}.`,
    expression: vitalShapeExpression(),
    check: ({ res }) => vitalShapeOk(res),
  },
  {
    key: "cy-component-codes",
    human: "The components of one reading have different codes.",
    expression: `component.select(${keyOf("code")}).isDistinct()`,
    check: ({ res }) => distinct((res.component ?? []).map((c: Json) => ccKey(c.code) ?? "?")),
  },
  {
    key: "cy-temp-exclude",
    human: "A temperature reading's optional components carry only reading-excluded (valueBoolean = true) and, when excluded, reading-exclusion-reason (valueCodeableConcept).",
    expression: `component.all((${codeIs(EXCLUDED_COMP)} and value.ofType(boolean) = true) or (${codeIs(EXCLUDE_REASON_COMP)} and value.ofType(CodeableConcept).exists())) and (component.where(${codeIs(EXCLUDE_REASON_COMP)}).exists() implies component.where(${codeIs(EXCLUDED_COMP)}).exists())`,
    check: ({ res }) => {
      const cs: Json[] = res.component ?? [];
      const hasEx = cs.some((c) => ccKey(c.code) === k(EXCLUDED_COMP));
      const hasReason = cs.some((c) => ccKey(c.code) === k(EXCLUDE_REASON_COMP));
      if (hasReason && !hasEx) return false;
      return cs.every((c) => (ccKey(c.code) === k(EXCLUDED_COMP) && c.valueBoolean === true)
        || (ccKey(c.code) === k(EXCLUDE_REASON_COMP) && c.valueCodeableConcept != null));
    },
  },
  {
    key: "cy-med-dose",
    human: `A medication dose is strictly positive with at most ${LIMITS.quantityMaxScale} decimals and below ${LIMITS.quantityLimit.toLocaleString("en-US")}.`,
    expression: `dosage.doseAndRate.dose.ofType(Quantity).value.all(toString().matches(${lit(decimalsRe(LIMITS.quantityMaxScale))}) and $this > 0 and $this < ${LIMITS.quantityLimit})`,
    check: ({ res }) => quantities(res).every((q) => decimalsOk(q.value, LIMITS.quantityMaxScale) && q.value > 0 && q.value < LIMITS.quantityLimit),
  },
];

function quantities(v: Json, out: Json[] = []): Json[] {
  if (Array.isArray(v)) v.forEach((x) => quantities(x, out));
  else if (v && typeof v === "object") for (const [key, x] of Object.entries(v)) { if ((key === "valueQuantity" || key === "doseQuantity") && x) out.push(x); quantities(x, out); }
  return out;
}
function rangeByUnit(r: Record<string, [number, number]>): string {
  return Object.entries(r).map(([u, [a, b]]) => `(value.code = ${lit(u)} and value.value >= ${num(a)} and value.value <= ${num(b)})`).join(" or ");
}
function inRange(q: Json, r: Record<string, [number, number]>): boolean {
  const b = r[q?.code];
  return !!b && typeof q.value === "number" && q.value >= b[0] - 1e-9 && q.value <= b[1] + 1e-9;
}
function vitalShapeExpression(): string {
  const parts: string[] = [];
  for (const [c, p] of Object.entries(VITAL_SIGN_PROFILES)) {
    const is = `(${keyOf("code")} = ${lit(sysCode(c))})`;
    if (p.units) parts.push(`(${is} implies value.ofType(Quantity).code in ${list([...p.units])})`);
    else for (const [kc, us] of Object.entries(p.components!)) {
      const { system, code } = parseConcept(kc);
      parts.push(`(${is} implies (value.empty() and component.where(${codeIs({ system, code })}).all(value.ofType(Quantity).code in ${list([...us])})))`);
    }
  }
  parts.push(`((${keyOf("code")} in ${list(VITAL)}) implies component.value.ofType(Quantity).all(code in ${list([...UCUM_VITALS_COMMON])}))`);
  return parts.join(" and ");
}
function vitalShapeOk(r: Json): boolean {
  const code = ccKey(r.code) ?? "";
  for (const [c, p] of Object.entries(VITAL_SIGN_PROFILES)) {
    if (sysCode(c) !== code) continue;
    if (p.units && !(r.valueQuantity && p.units.includes(r.valueQuantity.code))) return false;
    if (p.components) {
      if (r.valueQuantity || r.valueBoolean != null || r.valueCodeableConcept) return false;
      for (const [kc, us] of Object.entries(p.components)) for (const x of r.component ?? []) if (ccKey(x.code) === sysCode(kc) && !(x.valueQuantity && us.includes(x.valueQuantity.code))) return false;
    }
  }
  if (VITAL.includes(code)) for (const x of r.component ?? []) if (x.valueQuantity && !UCUM_VITALS_COMMON.includes(x.valueQuantity.code)) return false;
  return true;
}

/* ------------------------------------------------------------------ */
/* Bundle-level rules                                                  */
/* ------------------------------------------------------------------ */

const custom = (b: Json) => obsOf(b).filter((r) => r.effectiveDateTime != null && !RESERVED.includes(ccKey(r.code) ?? ""));
const CUSTOM_FP = `entry.resource.ofType(Observation).where(effective.ofType(dateTime).exists() and (${keyOf("code")} in ${list(RESERVED)}).not())`;
const shapeTag = (r: Json) => (typeof r.valueBoolean === "boolean" ? "b" : r.valueCodeableConcept ? "c" : r.valueQuantity ? `q:${r.valueQuantity.code}` : "r");
const SHAPE_FP = `iif(value.ofType(boolean).exists(), 'b', iif(value.ofType(CodeableConcept).exists(), 'c', iif(value.ofType(Quantity).exists(), 'q:' & value.code, 'r')))`;

const FLOW_NONE_FP = `${codeIs(OBS.flow)} and value.coding.where(system = ${lit(SYS.proposed)} and code = 'flow-none').exists()`;
const FLOW_LEVEL_FP = `${codeIs(OBS.flow)} and value.coding.where(system = ${lit(SYS.proposed)} and code in ('flow-spotting' | 'flow-light' | 'flow-moderate' | 'flow-heavy')).exists()`;
const BUILTIN_FLOW_CODES = new Set(["flow-none", "flow-spotting", "flow-light", "flow-moderate", "flow-heavy"]);
const isBuiltinFlow = (r: Json) => is(r, OBS.flow) && r.valueCodeableConcept?.coding?.length === 1 && r.valueCodeableConcept.coding[0].system === SYS.proposed && BUILTIN_FLOW_CODES.has(r.valueCodeableConcept.coding[0].code);
/** How many Observations matching `where` share the outer fact's effective string %t. */
const countAt = (where: string) => `%resource.entry.resource.ofType(Observation).where(${where} and effective.toString() = %t).count()`;
const INTERVALS_FP = `entry.resource.ofType(Observation).where(effective.ofType(Period).exists())`;
const DATED_DAYS_FP = `((entry.resource.ofType(Observation) | entry.resource.ofType(MedicationStatement)).effective.ofType(dateTime).select(toString().substring(0, 10)) | entry.resource.ofType(Observation).effective.ofType(Period).select(start.toString() | end.toString())).distinct()`;
/** Readings with components (custom series): every Observation with components except built-in temperature observations. */
const isBuiltinComp = (r: Json) => is(r, OBS.bbt) || is(r, OBS.skinTempDeviation) || is(r, OBS.skinTempAbsolute);
const READINGS_FP = `entry.resource.ofType(Observation).where(component.exists() and ${codeIs(OBS.bbt)}.not() and ${codeIs(OBS.skinTempDeviation)}.not() and ${codeIs(OBS.skinTempAbsolute)}.not())`;
/** The model's fact count (countFacts in model.ts) from a Bundle. */
const factCount = (b: Json) => resources(b).reduce((n, r) => {
  if (r.resourceType === "Observation") return n + (r.component && !isBuiltinComp(r) ? r.component.length : 1);
  return ["MedicationStatement", "Procedure", "Condition"].includes(r.resourceType) ? n + 1 : n;
}, 0);

export const BUNDLE_INVARIANTS: Invariant[] = [
  {
    key: "cy-b-local-id",
    human: "A resource:N fullUrl requires the matching string id N, with 1 to 64 decimal digits and no leading zeros.",
    expression: "entry.where(fullUrl.lower().startsWith('resource:')).all(fullUrl.matches('^resource:(0|[1-9][0-9]{0,63})$') and resource.id.exists() and fullUrl = ('resource:' & resource.id))",
    check: ({ res }) => res.entry.every((e: Json) => !localAddressIssue(e.fullUrl, e.resource?.id)),
  },
  {
    key: "cy-b-fullurl",
    human: "No two entries have the same fullUrl (any absolute URI; the decoder writes resource:N).",
    expression: "entry.fullUrl.isDistinct()",
    check: ({ res }) => distinct(res.entry.map((e: Json) => e.fullUrl)),
  },
  {
    key: "cy-b-references",
    human: "Every subject and asserter resolves, within the Bundle, to the Patient, and every Observation.device to the source app's Device (by fullUrl, or as a relative Type/id against the referring entry's RESTful fullUrl base; not version-specific); every Observation names the Device exactly when the Bundle has one.",
    expression: "entry.resource.select(subject | asserter).all(resolve() is Patient) and entry.resource.ofType(Observation).device.all(resolve() is Device) and iif(entry.resource.ofType(Device).exists(), entry.resource.ofType(Observation).all(device.exists()), entry.resource.ofType(Observation).all(device.empty()))",
    check: ({ res }) => {
      const hasDevice = res.entry.some((e: Json) => e.resource?.resourceType === "Device");
      return res.entry.every((e: Json) => {
        const r = e.resource ?? {};
        const to = (ref: Json) => resolveRef(res, e, ref?.reference)?.resourceType;
        if (r.subject && to(r.subject) !== "Patient") return false;
        if (r.asserter && to(r.asserter) !== "Patient") return false;
        if (r.resourceType === "Observation" && ((r.device != null) !== hasDevice || (r.device && to(r.device) !== "Device"))) return false;
        return true;
      });
    },
  },
  {
    key: "cy-b-span",
    human: `Every daily Observation, MedicationStatement, interval and screening answer lies in ${MIN_DATE}..${MAX_DATE}, every interval has start <= end, and all such dates span at most ${MAX_DAYS} days from earliest to latest.`,
    expression: [
      `${DATED_DAYS_FP}.all($this >= ${lit(MIN_DATE)} and $this <= ${lit(MAX_DATE)})`,
      `${INTERVALS_FP}.all(effective.start <= effective.end)`,
      `(${DATED_DAYS_FP}.empty() or (${DATED_DAYS_FP}.aggregate(iif($total.empty() or $this < $total, $this, $total)).toDate() + ${MAX_DAYS - 1} days >= ${DATED_DAYS_FP}.aggregate(iif($total.empty() or $this > $total, $this, $total)).toDate()))`,
    ].join(" and "),
    check: ({ res }) => {
      let min: string | null = null, max: string | null = null;
      const seen = (d: string) => {
        if (!isDate(d) || d < MIN_DATE || d > MAX_DATE) return false;
        if (min === null || d < min) min = d;
        if (max === null || d > max) max = d;
        return true;
      };
      for (const r of resources(res)) {
        if ((r.resourceType === "Observation" || r.resourceType === "MedicationStatement") && r.effectiveDateTime != null) {
          if (!seen(day(r.effectiveDateTime))) return false;
        }
        if (r.resourceType === "Observation" && r.effectivePeriod) {
          const { start, end } = r.effectivePeriod;
          if (!seen(String(start)) || !seen(String(end)) || start > end) return false;
        }
      }
      return min === null || max === null || dayDiff(min, max) + 1 <= MAX_DAYS;
    },
  },
  {
    key: "cy-b-bleeding-flow",
    human: "Every built-in flow fact (flow-none, flow-spotting, flow-light, flow-moderate, flow-heavy) has a bleeding fact of the same day and time: false with flow-none, true with any other built-in flow. Escape CodeableConcept values on menstrual-flow stand alone.",
    expression: `entry.resource.ofType(Observation).where(${FLOW_NONE_FP} or ${FLOW_LEVEL_FP}).select(effective.toString() & iif(value.coding.code = 'flow-none', '=false', '=true')).subsetOf(entry.resource.${isObs(OBS.bleeding)}.select(effective.toString() & '=' & value.toString()))`,
    check: ({ res }) => {
      const bl = new Set(obsOf(res).filter((r) => is(r, OBS.bleeding)).map((r) => `${r.effectiveDateTime}=${r.valueBoolean}`));
      return obsOf(res).filter(isBuiltinFlow).every((r) => bl.has(`${r.effectiveDateTime}=${r.valueCodeableConcept?.coding?.[0]?.code !== "flow-none"}`));
    },
  },
  {
    key: "cy-b-bbt",
    human: "All BBT readings share one unit.",
    expression: `entry.resource.${isObs(OBS.bbt)}.select(value.code).distinct().count() <= 1`,
    check: ({ res }) => new Set(obsOf(res).filter((r) => is(r, OBS.bbt)).map((r) => r.valueQuantity?.code)).size <= 1,
  },
  {
    key: "cy-b-skin",
    human: "Skin temperature readings are of one kind (deviation or absolute) and one unit.",
    expression: `entry.resource.ofType(Observation).where(${codeIs(OBS.skinTempDeviation)} or ${codeIs(OBS.skinTempAbsolute)}).select(code.coding.code & '/' & value.code).distinct().count() <= 1`,
    check: ({ res }) => new Set(obsOf(res).filter((r) => is(r, OBS.skinTempDeviation) || is(r, OBS.skinTempAbsolute)).map((r) => `${r.code.coding[0].code}/${r.valueQuantity?.code}`)).size <= 1,
  },
  {
    key: "cy-b-flow-count",
    human: "Per day and time, there are no more flow-none facts than false bleeding facts, and no more flow-level facts (spotting to heavy) than true bleeding facts: each flow fact pairs with its own bleeding fact. (Stated with FHIRPath 3.0 defineVariable, which the HL7 validator supports.)",
    expression: [[FLOW_NONE_FP, `${codeIs(OBS.bleeding)} and value = false`], [FLOW_LEVEL_FP, `${codeIs(OBS.bleeding)} and value = true`]].map(([f, b]) =>
      `entry.resource.ofType(Observation).where(${f}).all(effective.toString().defineVariable('t').select(${countAt(f)} <= ${countAt(b)}))`).join(" and "),
    check: ({ res }) => {
      const n = new Map<string, number>();
      const bump = (k: string, d: number) => n.set(k, (n.get(k) ?? 0) + d);
      for (const r of obsOf(res)) {
        if (isBuiltinFlow(r)) bump(`${r.effectiveDateTime}/${r.valueCodeableConcept?.coding?.[0]?.code === "flow-none" ? "f" : "t"}`, 1);
        if (is(r, OBS.bleeding)) bump(`${r.effectiveDateTime}/${r.valueBoolean ? "t" : "f"}`, -1);
      }
      return [...n.values()].every((v) => v <= 0);
    },
  },
  {
    key: "cy-b-interval-merge",
    human: "Intervals of one state (the same code and value) neither overlap nor touch: the decoder writes their union as one interval. (Stated with FHIRPath 3.0 defineVariable, which the HL7 validator supports.)",
    expression: `${INTERVALS_FP}.all(defineVariable('k', ${keyOf("code")} & '=' & ${keyOf("value")}).defineVariable('s', effective.start).defineVariable('e', effective.end).select(${INTERVALS_FP.replace("entry.", "%resource.entry.")}.where((${keyOf("code")} & '=' & ${keyOf("value")}) = %k and effective.start <= (%e + 1 day) and effective.end >= (%s - 1 day)).count() = 1))`,
    check: ({ res }) => {
      const iv = obsOf(res).filter((r) => r.effectivePeriod).map((r) => ({ k: `${ccKey(r.code)}=${ccKey(r.valueCodeableConcept)}`, s: r.effectivePeriod.start, e: r.effectivePeriod.end }));
      return iv.every((a, i) => iv.every((b, j) => i === j || a.k !== b.k || b.s > addDays(a.e, 1) || b.e < addDays(a.s, -1)));
    },
  },
  {
    key: "cy-b-components",
    human: "A component code has one shape (boolean, coded or quantity) and, as a quantity, one unit on the whole card.",
    expression: `${READINGS_FP}.component.select(${keyOf("code")}).distinct().count() = ${READINGS_FP}.component.select(${keyOf("code")} & '#' & ${SHAPE_FP}).distinct().count()`,
    check: ({ res }) => {
      const cs = obsOf(res).filter((r) => r.component && !isBuiltinComp(r)).flatMap((r) => r.component);
      return new Set(cs.map((c: Json) => ccKey(c.code))).size === new Set(cs.map((c: Json) => `${ccKey(c.code)}#${shapeTag(c)}`)).size;
    },
  },
  {
    key: "cy-b-custom-shape",
    human: "Each custom series has one shape (boolean, coded, quantity, or readings with components) and a quantity series one unit.",
    expression: `${CUSTOM_FP}.select(${keyOf("code")}).distinct().count() = ${CUSTOM_FP}.select(${keyOf("code")} & '#' & ${SHAPE_FP}).distinct().count()`,
    check: ({ res }) => { const c = custom(res); return new Set(c.map((r) => ccKey(r.code))).size === new Set(c.map((r) => `${ccKey(r.code)}#${shapeTag(r)}`)).size; },
  },
  {
    key: "cy-b-labels",
    human: "A non-built-in coded concept carries the same coding display on every occurrence (or none), and the same CodeableConcept text on every occurrence (or none).",
    expression: (() => {
      const esc = `entry.resource.descendants().ofType(CodeableConcept).where(coding.exists() and ((coding.system & '|' & coding.code) in ${list(BUILTIN_KEYS)}).not())`;
      return `${esc}.select(coding.system & '|' & coding.code).distinct().count() = ${esc}.select(coding.system & '|' & coding.code & '|' & coding.display).distinct().count() and ${esc}.select(coding.system & '|' & coding.code).distinct().count() = ${esc}.select(coding.system & '|' & coding.code & '|' & text).distinct().count()`;
    })(),
    check: ({ res }) => {
      const ccs = resources(res).flatMap((r) => codeableConcepts(r)).filter((cc) => cc.coding?.length === 1 && !BUILTIN_KEY_SET.has(k(cc.coding[0])));
      const keys = new Set(ccs.map((cc) => k(cc.coding[0]))).size;
      return keys === new Set(ccs.map((cc) => `${k(cc.coding[0])}|${cc.coding[0].display ?? ""}`)).size
        && keys === new Set(ccs.map((cc) => `${k(cc.coding[0])}|${cc.text ?? ""}`)).size;
    },
  },
  {
    key: "cy-b-limits",
    human: `At most ${LIMITS.maxCustomSeries} custom series, ${LIMITS.maxIntervals} intervals, ${LIMITS.maxProcedures} procedures, ${LIMITS.maxLabels} escape text/display strings and ${MAX_FACTS} facts (a reading with components counts one fact per component).`,
    expression: (() => {
      const esc = `entry.resource.descendants().ofType(CodeableConcept).where(coding.exists() and ((coding.system & '|' & coding.code) in ${list(BUILTIN_KEYS)}).not())`;
      return [
        `${CUSTOM_FP}.select(${keyOf("code")}).distinct().count() <= ${LIMITS.maxCustomSeries}`,
        `${INTERVALS_FP}.count() <= ${LIMITS.maxIntervals}`,
        `entry.resource.ofType(Procedure).count() <= ${LIMITS.maxProcedures}`,
        `(entry.resource.ofType(Observation).count() + entry.resource.ofType(MedicationStatement).count() + entry.resource.ofType(Procedure).count() + entry.resource.ofType(Condition).count() + ${READINGS_FP}.component.count() - ${READINGS_FP}.count()) <= ${MAX_FACTS}`,
        `(${esc}.where(coding.display.exists()).select(coding.system & '|' & coding.code).distinct().count() + ${esc}.where(text.exists()).select(coding.system & '|' & coding.code).distinct().count() + entry.resource.descendants().ofType(CodeableConcept).where(coding.empty() and text.exists()).select(text).distinct().count()) <= ${LIMITS.maxLabels}`,
      ].join(" and ");
    })(),
    check: ({ res }) => {
      const ccs = resources(res).flatMap((r) => codeableConcepts(r));
      const esc = ccs.filter((cc) => cc.coding?.length === 1 && !BUILTIN_KEY_SET.has(k(cc.coding[0])));
      const nLabels = new Set(esc.filter((cc) => cc.coding[0].display != null).map((cc) => k(cc.coding[0]))).size
        + new Set(esc.filter((cc) => cc.text != null).map((cc) => k(cc.coding[0]))).size
        + new Set(ccs.filter((cc) => !cc.coding?.length && cc.text != null).map((cc) => cc.text)).size;
      return new Set(custom(res).map((r) => ccKey(r.code))).size <= LIMITS.maxCustomSeries
        && obsOf(res).filter((r) => r.effectivePeriod).length <= LIMITS.maxIntervals
        && resources(res).filter((r) => r.resourceType === "Procedure").length <= LIMITS.maxProcedures
        && factCount(res) <= MAX_FACTS
        && nLabels <= LIMITS.maxLabels;
    },
  },
];

export const INVARIANTS = new Map<string, Invariant>([...RESOURCE_INVARIANTS, ...BUNDLE_INVARIANTS].map((i) => [i.key, i]));
void addDays; void INTERVAL_OBS;
