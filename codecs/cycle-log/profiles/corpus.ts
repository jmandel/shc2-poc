/**
 * corpus.ts — the decoder outputs the profile tests use, and the generated profiles, without
 * importing the lifter (so the profiles' own tests do not depend on the lifter's state).
 */
import { SAMPLES } from "../sample.ts";
import { randomModel } from "../codec-fixtures.ts";
import { emptyModel, errors, normalize, type CycleLog } from "../model.ts";
import { toBundle } from "../to-bundle.ts";
import { loadProfiles, type Profiles } from "./check.ts";
import { generate } from "./make-profiles.ts";

type Json = any;
/** The decoder's Bundle as a receiver parses it: toBundle shares Reference objects (SUBJECT, DEVICE_REF) between resources, so mutate a JSON copy. */
export const emit = (m: CycleLog): Json => JSON.parse(JSON.stringify(toBundle(m)));

let profilesP: Promise<{ p: Profiles; g: Json }> | null = null;
export function profiles() {
  profilesP ??= generate({ snapshot: true }).then((g) => ({ g, p: loadProfiles(g) }));
  return profilesP;
}

/** Decoder outputs to draw carriers from: the personas, and random models (small ones first). */
export function sources(nRandom = 120): { name: string; model: CycleLog }[] {
  const rand = Array.from({ length: nRandom }, (_, i) => ({ name: `random ${i + 1}`, model: randomModel(i + 1) }));
  const limits = [1, 2, 3, 4, 5, 6].map((s) => ({ name: `limits ${s}`, model: (randomModel as any)(s, true) as CycleLog }));
  return [...SAMPLES.map((s) => ({ name: s.name, model: s.model })), ...rand, ...limits, { name: "coverage model", model: coverageModel() }];
}

/**
 * Shapes neither the personas nor the random generator produce (a custom interval, labelled
 * escape answers and interval values, vital-sign boolean and coded series, labelled reading
 * components and procedures), so that every element the profiles allow is emitted somewhere.
 */
export function coverageModel(): CycleLog {
  const A = "https://app.invalid/cs";
  const c = (code: string) => ({ system: A, code, display: `Label ${code}` });
  const loinc = (code: string) => ({ system: "http://loinc.org", code });
  const m = emptyModel();
  m.source = { name: "Coverage app" };
  m.exportedAt = "2025-03-11T12:00-05:00";
  m.bleeding = [{ date: "2025-03-01", value: "light" }, { date: "2025-03-02", value: "no-bleeding" }];
  m.intervals = [
    { code: c("state-x"), value: c("on"), start: "2025-03-01", end: "2025-03-04" },
    { code: loinc("8659-5"), value: c("method-x"), start: "2025-03-05", end: "2025-03-07" },
    { code: loinc("82810-3"), value: c("preg-x"), start: "2025-03-01", end: "2025-03-02" },
    { code: loinc("63895-7"), value: c("lact-x"), start: "2025-03-03", end: "2025-03-10" },
  ];
  m.answers = [
    { date: "2025-03-01", question: "usual-cycle-length", value: c("irregular") },
    { date: "2025-03-01", question: "period-in-last-year", value: c("unsure") },
    { date: "2025-03-02", question: "periods-stopped", value: c("partly") },
  ];
  m.procedures = [{ date: "2025-03-02", code: c("proc") }];
  m.skinTemp = { kind: "deviation", unit: "Cel", entries: [{ date: "2025-03-01", value: 0.45, excluded: true, excludeReason: c("dist") }] };
  m.custom = [
    { code: loinc("40443-4"), shape: "boolean", entries: [{ date: "2025-03-01", value: true }, { date: "2025-03-02", value: false }] },
    { code: loinc("8889-8"), shape: "coded", entries: [{ date: "2025-03-01", value: c("v") }] },
    { code: c("checkin"), shape: "components", components: [{ code: c("part"), shape: "coded" }, { code: c("flag"), shape: "boolean" }], entries: [{ date: "2025-03-01", components: [{ code: c("part"), value: c("p1") }, { code: c("flag"), value: true }] }] },
  ];
  const errs = errors(m);
  if (errs.length) throw new Error(`coverage model invalid: ${errs.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  return normalize(m);
}
