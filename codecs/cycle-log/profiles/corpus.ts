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
  const m = emptyModel();
  m.source = { name: "Coverage app" };
  m.exportedAt = "2025-03-11T12:00-05:00";
  m.bleeding!["2025-03-01"] = "light";
  m.bleeding!["2025-03-02"] = "no-bleeding";
  m.intervals = [
    { code: `${A}|state-x`, value: `${A}|on`, start: "2025-03-01", end: "2025-03-04" },
    { code: "http://loinc.org|8659-5", value: `${A}|method-x`, start: "2025-03-05", end: "2025-03-07" },
    { code: "http://loinc.org|82810-3", value: `${A}|preg-x`, start: "2025-03-01", end: "2025-03-02" },
    { code: "http://loinc.org|63895-7", value: `${A}|lact-x`, start: "2025-03-03", end: "2025-03-10" },
  ];
  m.answers = [
    { question: "usual-cycle-length", date: "2025-03-01", value: `${A}|irregular` },
    { question: "period-in-last-year", date: "2025-03-01", value: `${A}|unsure` },
    { question: "periods-stopped", date: "2025-03-02", value: `${A}|partly` },
  ];
  m.procedures = [{ code: `${A}|proc`, date: "2025-03-02" }];
  m.skinTemp = { kind: "deviation", unit: "Cel", values: { "2025-03-01": [{ value: 0.45, excluded: true, excludeReason: `${A}|dist` }] } };
  m.custom = [
    { code: "http://loinc.org|40443-4", shape: "boolean", values: { "2025-03-01": true, "2025-03-02": false } },
    { code: "http://loinc.org|8889-8", shape: "coded", values: { "2025-03-01": [`${A}|v`] } },
    { code: `${A}|checkin`, shape: "components", components: [{ code: `${A}|part`, shape: "coded" }, { code: `${A}|flag`, shape: "boolean" }], values: { "2025-03-01": [`${A}|p1`, true] } },
  ] as any;
  m.labels = Object.fromEntries(["state-x", "on", "method-x", "preg-x", "lact-x", "irregular", "unsure", "partly", "proc", "dist", "v", "checkin", "part", "p1", "flag"].map((c) => [`${A}|${c}`, `Label ${c}`]));
  const errs = errors(m);
  if (errs.length) throw new Error(`coverage model invalid: ${errs.map((e) => `${e.path}: ${e.message}`).join("; ")}`);
  return normalize(m);
}
