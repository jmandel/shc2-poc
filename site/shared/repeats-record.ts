// A hand-made record whose entries repeat and disagree, for the viewer's tests and one site check: every
// case the model carries as recorded (MODEL.md §8, "Repeats are separate facts, never merged"). It goes
// through the codec (model → card → Bundle) in the tests, never as hand-written FHIR. No DOM.

import { addDays, emptyModel, SYS, type Coding, type CycleLog } from "../../codecs/cycle-log/model.ts";

export const REPEAT_START = "2026-03-01";
const D = (n: number) => addDays(REPEAT_START, n);
const DT = (n: number, hm: string) => `${D(n)}T${hm}-05:00`;
const sct = (code: string): Coding => ({ system: SYS.sct, code });
const loinc = (code: string): Coding => ({ system: SYS.loinc, code });

/** Day offsets from REPEAT_START of the cases, for the tests to find them. */
export const REPEAT_DAYS = {
  /** bleeding: "no-bleeding" without a time beside "spotting" at 08:00 (the entries disagree) */
  untimedDisagrees: 3,
  /** bleeding: "light" and "heavy" both at 09:00; two identical pain scores; a symptom twice; taken and not-taken at one time; two untimed readings */
  sameTime: 4,
  /** bleeding: "moderate" twice, untimed (identical); pain 3 and 7 at one time; a dose twice, untimed; two readings at one time */
  identical: 5,
  /** two identical basal temperatures, untimed */
  bbtTwice: 10,
  /** two different basal temperatures, untimed */
  bbtDiffer: 11,
  /** a question answered twice differently */
  answers: 1,
};

export function repeatsModel(): CycleLog {
  const m = emptyModel();
  m.conditions = [{ code: sct("237055002"), status: "active" }, { code: sct("237055002"), status: "resolved" }];
  m.bleeding = [
    { date: D(2), value: "light" },
    { date: D(3), value: "no-bleeding" },
    { date: DT(3, "08:00"), value: "spotting" },
    { date: DT(4, "09:00"), value: "light" },
    { date: DT(4, "09:00"), value: "heavy" },
    { date: D(5), value: "moderate" },
    { date: D(5), value: "moderate" },
    { date: D(6), value: "light" },
    { date: D(29), value: "spotting" },
  ];
  m.pain = [
    { date: D(4), value: 5 },
    { date: D(4), value: 5 },
    { date: DT(5, "07:30"), value: 3 },
    { date: DT(5, "07:30"), value: 7 },
  ];
  m.symptoms = [
    { date: D(4), value: sct("43548008") },
    { date: D(4), value: sct("43548008") },
  ];
  m.bbt = {
    unit: "Cel",
    entries: [
      { date: D(9), value: 36.4 },
      { date: D(10), value: 36.45 },
      { date: D(10), value: 36.45 },
      { date: D(11), value: 36.4 },
      { date: D(11), value: 36.55 },
      { date: D(12), value: 36.6 },
    ],
  };
  m.medications = [
    { date: DT(4, "08:00"), code: sct("38268001"), status: "taken" },
    { date: DT(4, "08:00"), code: sct("38268001"), status: "not-taken" },
    { date: D(5), code: sct("38268001"), status: "taken" },
    { date: D(5), code: sct("38268001"), status: "taken" },
    { date: D(6), code: sct("38268001"), status: "taken" },
  ];
  m.answers = [
    { question: "usual-cycle-length", date: D(1), value: "26-32" },
    { question: "usual-cycle-length", date: D(1), value: "33-35" },
  ];
  const bp = (date: string, dia: number, sys: number) => ({
    date,
    components: [
      { code: loinc("8462-4"), value: dia },
      { code: loinc("8480-6"), value: sys },
    ],
  });
  m.custom = [{
    code: loinc("85354-9"),
    shape: "components",
    components: [
      { code: loinc("8462-4"), shape: "quantity", unit: "mm[Hg]" },
      { code: loinc("8480-6"), shape: "quantity", unit: "mm[Hg]" },
    ],
    entries: [
      bp(D(4), 79, 121),
      bp(D(4), 84, 128),
      bp(DT(5, "07:00"), 80, 125),
      bp(DT(5, "07:00"), 82, 131),
      bp(D(7), 80, 120),
    ],
  }];
  return m;
}
