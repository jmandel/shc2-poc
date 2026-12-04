// A hand-made record whose entries repeat and disagree, for the viewer's tests and one site check: every
// case the model carries as recorded (MODEL.md §8, "Repeats are separate facts, never merged"). It goes
// through the codec (model → card → Bundle) in the tests, never as hand-written FHIR. No DOM.

import { addDays, emptyModel, type CycleLog } from "../../codecs/cycle-log/model.ts";

const T = (hm: string) => `${hm}-05:00`;
export const REPEAT_START = "2026-03-01";
const D = (n: number) => addDays(REPEAT_START, n);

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
  m.conditions = [{ code: "237055002", status: "active" }, { code: "237055002", status: "resolved" }];
  m.bleeding = {
    [D(2)]: "light",
    [D(3)]: [{ value: "no-bleeding" }, { value: "spotting", time: T("08:00") }],
    [D(4)]: [{ value: "light", time: T("09:00") }, { value: "heavy", time: T("09:00") }],
    [D(5)]: [{ value: "moderate" }, { value: "moderate" }],
    [D(6)]: "light",
    [D(29)]: "spotting",
  };
  m.pain = {
    [D(4)]: [{ value: 5 }, { value: 5 }],
    [D(5)]: [{ value: 3, time: T("07:30") }, { value: 7, time: T("07:30") }],
  };
  m.symptoms = {
    [D(4)]: [{ value: "43548008" }, { value: "43548008" }],
  };
  m.bbt = {
    unit: "Cel",
    values: {
      [D(9)]: 36.4,
      [D(10)]: [{ value: 36.45 }, { value: 36.45 }],
      [D(11)]: [{ value: 36.4 }, { value: 36.55 }],
      [D(12)]: 36.6,
    },
  };
  m.medications = {
    [D(4)]: [{ value: { code: "38268001", status: "taken" }, time: T("08:00") }, { value: { code: "38268001", status: "not-taken" }, time: T("08:00") }],
    [D(5)]: [{ value: { code: "38268001", status: "taken" } }, { value: { code: "38268001", status: "taken" } }],
    [D(6)]: [{ code: "38268001", status: "taken" }],
  };
  m.answers = [
    { question: "usual-cycle-length", date: D(1), value: "26-32" },
    { question: "usual-cycle-length", date: D(1), value: "33-35" },
  ];
  m.custom = [{
    code: "http://loinc.org|85354-9",
    shape: "components",
    components: [
      { code: "http://loinc.org|8462-4", shape: "quantity", unit: "mm[Hg]" },
      { code: "http://loinc.org|8480-6", shape: "quantity", unit: "mm[Hg]" },
    ],
    values: {
      [D(4)]: [{ value: [79, 121] }, { value: [84, 128] }],
      [D(5)]: [{ value: [80, 125], time: T("07:00") }, { value: [82, 131], time: T("07:00") }],
      [D(7)]: [80, 120],
    },
  }];
  return m;
}
